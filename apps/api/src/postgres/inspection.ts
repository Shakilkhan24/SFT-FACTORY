// The read side of the API: the overview the dashboard renders, task and run
// lists, a task's event history, and the audit explanation of one event.
//
// Lists and the overview read the `task_current` projection (the worker's
// projector keeps it current). A single task is read from `tasks`, the source
// of truth, so a task is visible the moment its intake commits even if the
// projector has not caught up.
import { TERMINAL } from '@factory/contracts';
import { PROJECTOR_CURSOR, sql } from '@factory/store';

import type { InspectionPort } from '../ports.js';

import type { UnitOfWork } from './unit-of-work.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const OVERVIEW_ROWS = 50;

// The driver returns timestamps as Date; the store's generated-column types
// do not unwrap to that, so accept what arrives and normalise it.
const iso = (value: unknown): string | null =>
  value === null || value === undefined ? null : new Date(value as Date | string).toISOString();

const hex = (value: Uint8Array | Buffer | null): string | null =>
  value === null ? null : `sha256:${Buffer.from(value).toString('hex')}`;

/** Keyset cursor over (last_activity_at desc, task_id desc). */
const encodeCursor = (at: string, taskId: string): string =>
  Buffer.from(JSON.stringify([at, taskId]), 'utf8').toString('base64url');

const decodeCursor = (cursor: string): readonly [string, string] | undefined => {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string' &&
      !Number.isNaN(Date.parse(value[0]))
    ) {
      return [value[0], value[1]];
    }
  } catch {
    // fall through: an unreadable cursor is treated as no cursor
  }
  return undefined;
};

interface TaskCurrentRow {
  readonly task_id: string;
  readonly repo: string;
  readonly workflow: string;
  readonly state: string;
  readonly risk_tier: string | null;
  readonly needs_human: boolean;
  readonly last_activity_at: Date | string;
  readonly spent_usd_micros: number | string;
  readonly budget_usd_micros: number | string;
  readonly summary: unknown;
}

const viewOf = (row: TaskCurrentRow): Record<string, unknown> => ({
  taskId: row.task_id,
  repo: row.repo,
  workflow: row.workflow,
  state: row.state,
  riskTier: row.risk_tier,
  needsHuman: row.needs_human,
  lastActivityAt: iso(row.last_activity_at),
  spentUsdMicros: Number(row.spent_usd_micros),
  budgetUsdMicros: Number(row.budget_usd_micros),
  summary: row.summary,
});

export class PostgresInspectionPort implements InspectionPort {
  readonly #uow: UnitOfWork;

  public constructor(uow: UnitOfWork) {
    this.#uow = uow;
  }

  public async overview(): ReturnType<InspectionPort['overview']> {
    const db = this.#uow.executor();
    const terminal = [...TERMINAL];

    const [needsHumanRows, pendingApprovals, inFlightRows, outcomeRows, health, cost] =
      await Promise.all([
        db
          .selectFrom('task_current')
          .selectAll()
          .where('needs_human', '=', true)
          .orderBy('last_activity_at', 'asc')
          .limit(OVERVIEW_ROWS)
          .execute(),
        db
          .selectFrom('approvals')
          .select(['id', 'task_id', 'type', 'requested_at', 'expires_at'])
          .where('status', '=', 'requested')
          .orderBy('expires_at', 'asc')
          .limit(OVERVIEW_ROWS)
          .execute(),
        db
          .selectFrom('task_current')
          .selectAll()
          .where('state', 'not in', terminal)
          .orderBy('last_activity_at', 'desc')
          .limit(OVERVIEW_ROWS)
          .execute(),
        db
          .selectFrom('task_current')
          .selectAll()
          .where('state', 'in', terminal)
          .orderBy('last_activity_at', 'desc')
          .limit(OVERVIEW_ROWS)
          .execute(),
        this.#health(),
        db
          .selectFrom('task_current')
          .select(['workflow', sql<string>`sum(spent_usd_micros)`.as('usd')])
          .groupBy('workflow')
          .execute(),
      ]);

    return {
      needsYou: [
        ...pendingApprovals.map((approval) => ({
          kind: 'approval',
          approvalId: approval.id,
          taskId: approval.task_id,
          title: `${approval.type} approval`,
          requestedAt: iso(approval.requested_at),
          expiresAt: iso(approval.expires_at),
        })),
        ...needsHumanRows.map((row) => ({
          kind: 'escalation',
          taskId: row.task_id,
          riskTier: row.risk_tier,
          title: `${row.workflow} task in ${row.state}`,
          requestedAt: iso(row.last_activity_at),
        })),
      ],
      inFlight: inFlightRows.map((row) => viewOf(row)),
      recentOutcomes: outcomeRows.map((row) => ({
        taskId: row.task_id,
        repo: row.repo,
        workflow: row.workflow,
        outcome: row.state,
        completedAt: iso(row.last_activity_at),
      })),
      health: { checks: health },
      cost: {
        byWorkflow: cost.map((row) => ({ workflow: row.workflow, usdMicros: Number(row.usd) })),
      },
    };
  }

  public async tasks(filter: Parameters<InspectionPort['tasks']>[0]): ReturnType<InspectionPort['tasks']> {
    const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    let query = this.#uow.executor().selectFrom('task_current').selectAll();
    if (filter.state !== undefined) {
      query = query.where('state', '=', filter.state);
    }
    if (filter.repo !== undefined) {
      query = query.where('repo', '=', filter.repo);
    }
    if (filter.workflow !== undefined) {
      query = query.where('workflow', '=', filter.workflow);
    }
    const after = filter.cursor === undefined ? undefined : decodeCursor(filter.cursor);
    if (after !== undefined) {
      const [at, taskId] = after;
      query = query.where(sql<boolean>`(last_activity_at, task_id) < (${at}::timestamptz, ${taskId})`);
    }
    const rows = await query
      .orderBy('last_activity_at', 'desc')
      .orderBy('task_id', 'desc')
      .limit(limit + 1)
      .execute();
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => viewOf(row)),
      ...(rows.length > limit && last !== undefined
        ? { nextCursor: encodeCursor(iso(last.last_activity_at) ?? '', last.task_id) }
        : {}),
    };
  }

  public async task(id: string): Promise<Record<string, unknown> | undefined> {
    const db = this.#uow.executor();
    const row = await db.selectFrom('tasks').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) {
      return undefined;
    }
    const view = await db
      .selectFrom('task_current')
      .select(['needs_human', 'last_activity_at', 'summary'])
      .where('task_id', '=', id)
      .executeTakeFirst();
    return {
      taskId: row.id,
      repo: row.repo,
      workflow: row.workflow,
      state: row.state,
      version: row.version,
      autonomyLevel: row.autonomy_level,
      riskTier: row.risk_tier,
      source: row.source,
      specSha256: hex(row.spec_sha256),
      graphSha256: hex(row.graph_sha256),
      oracleId: row.oracle_id,
      definitionSha: row.definition_sha,
      correlationId: row.correlation_id,
      budgetUsdMicros: Number(row.budget_usd_micros),
      spentUsdMicros: Number(row.spent_usd_micros),
      escalation: row.escalation,
      createdBy: row.created_by,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      terminalAt: iso(row.terminal_at),
      needsHuman: view?.needs_human ?? false,
      lastActivityAt: iso(view?.last_activity_at ?? row.updated_at),
      summary: view?.summary ?? {},
    };
  }

  public async taskEvents(id: string): Promise<readonly unknown[]> {
    const rows = await this.#uow
      .executor()
      .selectFrom('events')
      .select([
        'seq',
        'event_id',
        'event_type',
        'occurred_at',
        'actor_kind',
        'actor_id',
        'aggregate_version',
        'payload',
      ])
      .where('aggregate_kind', '=', 'task')
      .where('aggregate_id', '=', id)
      .orderBy('seq', 'asc')
      .limit(1000)
      .execute();
    return rows.map((row) => ({
      seq: Number(row.seq),
      eventId: row.event_id,
      eventType: row.event_type,
      occurredAt: iso(row.occurred_at),
      actor: { kind: row.actor_kind, id: row.actor_id },
      aggregateVersion: row.aggregate_version,
      payload: row.payload,
    }));
  }

  public async taskRuns(id: string): Promise<readonly unknown[]> {
    const rows = await this.#uow
      .executor()
      .selectFrom('runs')
      .selectAll()
      .where('task_id', '=', id)
      .orderBy('started_at', 'asc')
      .execute();
    return rows.map((row) => this.#runView(row));
  }

  public async run(id: string): Promise<Record<string, unknown> | undefined> {
    const row = await this.#uow
      .executor()
      .selectFrom('runs')
      .selectAll()
      .where('run_id', '=', id)
      .executeTakeFirst();
    return row === undefined ? undefined : this.#runView(row);
  }

  public runArtefact(): ReturnType<InspectionPort['runArtefact']> {
    // Artefact bytes live in the object store, which the API reaches once
    // the store adapters exist (revival plan RV-4). Until then nothing is
    // served, rather than a link that does not resolve.
    return Promise.resolve(undefined);
  }

  public async metricsSummary(): Promise<Record<string, unknown>> {
    const db = this.#uow.executor();
    const [byState, totals, lastSeq, killSwitch] = await Promise.all([
      db
        .selectFrom('task_current')
        .select(['state', sql<string>`count(*)`.as('count')])
        .groupBy('state')
        .execute(),
      db
        .selectFrom('task_current')
        .select([
          sql<string>`count(*)`.as('tasks'),
          sql<string>`coalesce(sum(spent_usd_micros), 0)`.as('spent'),
        ])
        .executeTakeFirstOrThrow(),
      db.selectFrom('events').select(sql<string>`coalesce(max(seq), 0)`.as('seq')).executeTakeFirstOrThrow(),
      db.selectFrom('kill_switch').select('engaged').where('id', '=', 1).executeTakeFirst(),
    ]);
    return {
      tasksTotal: Number(totals.tasks),
      tasksByState: Object.fromEntries(byState.map((row) => [row.state, Number(row.count)])),
      spentUsdMicros: Number(totals.spent),
      eventsTotal: Number(lastSeq.seq),
      killSwitchEngaged: killSwitch?.engaged ?? true,
    };
  }

  public async auditExplain(eventId: string): Promise<Record<string, unknown> | undefined> {
    const row = await this.#uow
      .executor()
      .selectFrom('events')
      .selectAll()
      .where('event_id', '=', eventId)
      .executeTakeFirst();
    if (row === undefined) {
      return undefined;
    }
    return {
      eventId: row.event_id,
      seq: Number(row.seq),
      eventType: row.event_type,
      occurredAt: iso(row.occurred_at),
      aggregate: { kind: row.aggregate_kind, id: row.aggregate_id, version: row.aggregate_version },
      actor: { kind: row.actor_kind, id: row.actor_id },
      authority: row.authority,
      correlationId: row.correlation_id,
      causationId: row.causation_id,
      payload: row.payload,
      redaction: row.redaction,
      chain: { hash: hex(row.hash), prevHash: hex(row.prev_hash) },
    };
  }

  /** What the overview's health region shows: the conditions that need a human. */
  async #health(): Promise<readonly Record<string, unknown>[]> {
    const db = this.#uow.executor();
    const [killSwitch, lastSeq, cursor] = await Promise.all([
      db.selectFrom('kill_switch').select(['engaged', 'reason']).where('id', '=', 1).executeTakeFirst(),
      db.selectFrom('events').select(sql<string>`coalesce(max(seq), 0)`.as('seq')).executeTakeFirstOrThrow(),
      db
        .selectFrom('projection_cursors')
        .select('last_seq')
        .where('name', '=', PROJECTOR_CURSOR)
        .executeTakeFirst(),
    ]);
    const checks: Record<string, unknown>[] = [];
    if (killSwitch?.engaged !== false) {
      checks.push({
        capability: 'kill-switch',
        severity: 'failing',
        detail: `the kill switch is engaged${killSwitch?.reason ? `: ${killSwitch.reason}` : ''}`,
      });
    }
    const lag = Number(lastSeq.seq) - Number(cursor?.last_seq ?? 0);
    if (lag > 0) {
      checks.push({
        capability: 'projector',
        severity: lag > 1000 ? 'degraded' : 'stale',
        detail: `the views are ${String(lag)} event(s) behind the log`,
      });
    }
    return checks;
  }

  #runView(row: {
    readonly run_id: string;
    readonly task_id: string;
    readonly node_id: string | null;
    readonly attempt: number;
    readonly role: string;
    readonly stage_kind: string;
    readonly executor_kind: string;
    readonly status: string;
    readonly outcome: string | null;
    readonly failure_class: string | null;
    readonly started_at: unknown;
    readonly ended_at: unknown;
    readonly record_sha256: Uint8Array | Buffer | null;
    readonly cost_usd_micros: number | string;
    readonly tokens: unknown;
  }): Record<string, unknown> {
    return {
      runId: row.run_id,
      taskId: row.task_id,
      nodeId: row.node_id,
      attempt: row.attempt,
      role: row.role,
      stageKind: row.stage_kind,
      executorKind: row.executor_kind,
      status: row.status,
      outcome: row.outcome,
      failureClass: row.failure_class,
      startedAt: iso(row.started_at),
      endedAt: iso(row.ended_at),
      recordSha256: hex(row.record_sha256),
      costUsdMicros: Number(row.cost_usd_micros),
      tokens: row.tokens,
    };
  }
}
