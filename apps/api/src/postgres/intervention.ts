// Human interventions on a running factory.
//
// cancel and escalate are real state transitions, made through the domain
// state machine so its table and guards decide whether they are allowed.
// pause, resume and rerun are refused: the 19-state machine has no paused
// state, and inventing one is a design decision, not wiring.
import { randomBytes } from 'node:crypto';

import { prefixedUlid, sha256Json, type Clock, type TaskState } from '@factory/contracts';
import { StateMachine } from '@factory/domain';
import { PostgresStateMachineStore } from '@factory/orchestrator';
import type { FactoryDatabase, Kysely, PostgresEventLog } from '@factory/store';

import type { InterventionPort } from '../ports.js';
import { refusal } from '../problem.js';

import type { UnitOfWork } from './unit-of-work.js';

/** How long a temporary-grant request waits for a decision. */
const GRANT_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;

const TARGET: Readonly<Partial<Record<string, TaskState>>> = {
  cancel: 'ABANDONED',
  escalate: 'ESCALATED',
};

export interface InterventionOptions {
  readonly db: Kysely<FactoryDatabase>;
  readonly eventLog: PostgresEventLog;
  readonly uow: UnitOfWork;
  readonly clock: Clock;
  /** Who may decide a temporary-grant request: the owner allow-list. */
  readonly approvers: readonly string[];
}

export class PostgresInterventionPort implements InterventionPort {
  readonly #options: InterventionOptions;
  readonly #machine: StateMachine;

  public constructor(options: InterventionOptions) {
    this.#options = options;
    // The state machine takes its own row lock and transaction on the pool:
    // a state change commits with its own transition event, independently
    // of the access-point event the handler records afterwards.
    this.#machine = new StateMachine(
      new PostgresStateMachineStore({ db: options.db, eventLog: options.eventLog }),
    );
  }

  public async act(
    taskId: string,
    action: 'pause' | 'resume' | 'cancel' | 'escalate' | 'rerun',
    reason: string,
    identity: string,
  ): ReturnType<InterventionPort['act']> {
    const to = TARGET[action];
    if (to === undefined) {
      return {
        ok: false,
        refusal: refusal(
          'conflict',
          `"${action}" is not available: the task state machine has no paused or rerun state yet`,
        ),
      };
    }

    const task = await this.#options.db
      .selectFrom('tasks')
      .select(['version'])
      .where('id', '=', taskId)
      .executeTakeFirst();
    if (task === undefined) {
      return { ok: false, refusal: refusal('validation', `there is no task "${taskId}"`, 404) };
    }

    const outcome = await this.#machine.transition({
      taskId,
      to,
      trigger: `human:${action}`,
      actor: { kind: 'human', id: identity },
      authority: { basis: 'human-access-point' },
      expectedVersion: task.version,
      eventType: 'policy.escalated',
      payload: { action, reason, by: identity },
      facts: action === 'cancel' ? { cancelledByHuman: true } : { escalationTrigger: 'human' },
    });
    if (!outcome.ok) {
      return {
        ok: false,
        refusal: refusal('conflict', `the task cannot ${action} now: ${outcome.message}`),
      };
    }
    return { ok: true, value: { taskId, action } };
  }

  public async flagDefect(taskId: string): ReturnType<InterventionPort['flagDefect']> {
    const task = await this.#options.uow
      .executor()
      .selectFrom('tasks')
      .select('id')
      .where('id', '=', taskId)
      .executeTakeFirst();
    if (task === undefined) {
      return { ok: false, refusal: refusal('validation', `there is no task "${taskId}"`, 404) };
    }
    // The flag itself is the access-point event the handler records.
    return { ok: true, value: { taskId } };
  }

  public async createTemporaryGrant(
    input: Parameters<InterventionPort['createTemporaryGrant']>[0],
  ): ReturnType<InterventionPort['createTemporaryGrant']> {
    const db = this.#options.uow.executor();
    const task = await db.selectFrom('tasks').select('id').where('id', '=', input.taskId).executeTakeFirst();
    if (task === undefined) {
      return { ok: false, refusal: refusal('validation', `there is no task "${input.taskId}"`, 404) };
    }
    // The request is an approval bound to exactly this grant. It confers
    // nothing until a listed approver grants it.
    const grant = {
      taskId: input.taskId,
      capability: input.capability,
      scope: input.scope,
      ttlSeconds: input.ttlSeconds,
      reason: input.reason,
      requestedBy: input.identity,
    };
    const now = this.#options.clock.now();
    const approvalId = prefixedUlid('apr', now.getTime(), (n) => randomBytes(n));
    await db
      .insertInto('approvals')
      .values({
        id: approvalId,
        task_id: input.taskId,
        type: 'temporary-grant',
        artefact_kind: 'temporary-grant',
        artefact_ref: `${input.capability}@${input.scope}`,
        artefact_sha256: Buffer.from(sha256Json(grant), 'hex'),
        approvers: [...this.#options.approvers],
        status: 'requested',
        expires_at: new Date(now.getTime() + GRANT_REQUEST_TTL_MS),
      })
      .execute();
    return { ok: true, value: { approvalId } };
  }
}
