// Approvals. The handler checks who may decide, the artefact hash and the
// expiry before calling `decide`; this port adds the compare-and-set that
// makes a decision happen once: it only moves a row that is still
// `requested` and unexpired, so two concurrent decisions cannot both win.
import { sql } from '@factory/store';

import type { ApprovalPort } from '../ports.js';
import { refusal } from '../problem.js';

import type { UnitOfWork } from './unit-of-work.js';

const iso = (value: unknown): string => new Date(value as Date | string).toISOString();
const digest = (value: Uint8Array): `sha256:${string}` =>
  `sha256:${Buffer.from(value).toString('hex')}`;

const APPROVAL_STATUSES = ['requested', 'granted', 'refused', 'expired', 'revoked', 'consumed', 'void'] as const;
type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
const isApprovalStatus = (value: string): value is ApprovalStatus =>
  (APPROVAL_STATUSES as readonly string[]).includes(value);

interface ApprovalRow {
  readonly id: string;
  readonly task_id: string;
  readonly type: string;
  readonly artefact_kind: string;
  readonly artefact_ref: string;
  readonly artefact_sha256: Uint8Array;
  readonly approvers: readonly string[];
  readonly status: string;
  readonly requested_at: unknown;
  readonly expires_at: unknown;
}

const summaryOf = (row: ApprovalRow) => ({
  id: row.id,
  taskId: row.task_id,
  type: row.type,
  artefactRef: row.artefact_ref,
  artefactSha256: digest(row.artefact_sha256),
  approvers: row.approvers,
  status: row.status,
  requestedAt: iso(row.requested_at),
  expiresAt: iso(row.expires_at),
});

export class PostgresApprovalPort implements ApprovalPort {
  readonly #uow: UnitOfWork;

  public constructor(uow: UnitOfWork) {
    this.#uow = uow;
  }

  public async list(status?: string): ReturnType<ApprovalPort['list']> {
    let query = this.#uow.executor().selectFrom('approvals').selectAll();
    if (status !== undefined) {
      // An unknown status matches nothing; it is not an error worth a 400.
      if (!isApprovalStatus(status)) return [];
      query = query.where('status', '=', status);
    }
    const rows = await query.orderBy('requested_at', 'desc').limit(200).execute();
    return rows.map((row) => summaryOf(row));
  }

  public async byId(id: string): ReturnType<ApprovalPort['byId']> {
    const row = await this.#uow
      .executor()
      .selectFrom('approvals')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) {
      return undefined;
    }
    return {
      ...summaryOf(row),
      // The artefact's content lives in the object store (RV-4). The binding
      // that matters for the decision, its kind, ref and digest, is here.
      artefact: {
        kind: row.artefact_kind,
        ref: row.artefact_ref,
        sha256: digest(row.artefact_sha256),
        blocks: [],
      },
    };
  }

  public async decide(
    id: string,
    decision: Parameters<ApprovalPort['decide']>[1],
  ): ReturnType<ApprovalPort['decide']> {
    const status = decision.decision === 'grant' ? 'granted' : 'refused';
    const updated = await this.#uow
      .executor()
      .updateTable('approvals')
      .set({
        status,
        decided_at: sql<Date>`now()`,
        decided_by: decision.identity,
        comment: decision.comment ?? null,
        review_minutes: decision.reviewMinutes ?? null,
        security_scope_ack: decision.securityScopeAck === true,
      })
      .where('id', '=', id)
      .where('status', '=', 'requested')
      .where('expires_at', '>', sql<Date>`now()`)
      .returning(['id', 'status'])
      .executeTakeFirst();
    if (updated === undefined) {
      return { ok: false, refusal: await this.#whyNot(id) };
    }
    return { ok: true, value: { id: updated.id, status: updated.status } };
  }

  public async revoke(id: string, reason: string): ReturnType<ApprovalPort['revoke']> {
    const updated = await this.#uow
      .executor()
      .updateTable('approvals')
      .set({ status: 'revoked', comment: reason })
      .where('id', '=', id)
      .where('status', 'in', ['requested', 'granted'])
      .returning(['id', 'status'])
      .executeTakeFirst();
    if (updated === undefined) {
      return { ok: false, refusal: await this.#whyNot(id) };
    }
    return { ok: true, value: { id: updated.id, status: updated.status } };
  }

  async #whyNot(id: string) {
    const row = await this.#uow
      .executor()
      .selectFrom('approvals')
      .select(['status', 'expires_at'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) {
      return refusal('validation', `there is no approval "${id}"`, 404);
    }
    if (row.status === 'requested') {
      return refusal('expired', `the approval "${id}" expired at ${iso(row.expires_at)}`);
    }
    return refusal('conflict', `the approval "${id}" is already ${row.status}`);
  }
}
