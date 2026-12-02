// The worker's composition: which loops run, against which database roles.
//
// What runs today (RV-3):
//   * the projector, as `factory_projector`, folding the event log into
//     `task_current` so the API's lists and overview are current;
//   * the lease reaper, as `factory_app`, re-queuing jobs whose worker died.
//
// What does not run yet, on purpose:
//   * the claim and execution loop. There are no production stage executors
//     until the model gateway (RV-4) and the agent harness (RV-5) exist, and
//     a loop that claims work it cannot execute would burn attempts and
//     dead-letter real jobs. Nothing enqueues jobs yet either.
//   * the edge-outbox drain. Only the gateway edge writes `edge_outbox`, and
//     it arrives with RV-4.
import type { Clock } from '@factory/orchestrator';
import { PostgresJobQueue } from '@factory/orchestrator';
import {
  PROJECTOR_CURSOR,
  PostgresCursorStore,
  PostgresEventLog,
  PostgresEventSource,
  PostgresProjectionStore,
  Projector,
  sql,
  type FactoryDatabase,
  type Kysely,
} from '@factory/store';

import { Periodic, type LoopStatus } from './periodic.js';

/** The structured-logger surface the worker uses; pino satisfies it. */
export interface WorkerLogger {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
  error(fields: object, message: string): void;
}

export interface WorkerDeps {
  /** A pool running as `factory_projector`. */
  readonly projectorDb: Kysely<FactoryDatabase>;
  /** A pool running as `factory_app`. */
  readonly appDb: Kysely<FactoryDatabase>;
  readonly clock: Clock;
  readonly log: WorkerLogger;
  readonly workerId: string;
  readonly projectorIntervalMs: number;
  readonly reaperIntervalMs: number;
}

/** Passes per projector tick; a backlog drains over several ticks, not one long transaction run. */
const MAX_PASSES_PER_TICK = 20;

/** A loop that has failed this many ticks in a row makes the worker not ready. */
export const UNREADY_AFTER_FAILURES = 3;

export interface WorkerStatus {
  readonly workerId: string;
  readonly ready: boolean;
  readonly loops: readonly LoopStatus[];
  readonly projector: { readonly cursor: number; readonly headSeq: number; readonly lag: number } | undefined;
}

export interface Worker {
  start(): void;
  stop(): Promise<void>;
  status(): Promise<WorkerStatus>;
  /** Run every loop once, now. For tests and `factory doctor`. */
  runOnce(): Promise<void>;
}

export const createWorker = (deps: WorkerDeps): Worker => {
  const { log } = deps;

  const cursors = new PostgresCursorStore(deps.projectorDb);
  const projector = new Projector({
    events: new PostgresEventSource(new PostgresEventLog({ db: deps.projectorDb })),
    store: new PostgresProjectionStore({ db: deps.projectorDb, cursors }),
    cursors,
  });
  const queue = new PostgresJobQueue({ db: deps.appDb });

  const loops = [
    new Periodic({
      name: 'projector',
      intervalMs: deps.projectorIntervalMs,
      tick: async () => {
        const passes = await projector.catchUp(MAX_PASSES_PER_TICK);
        const read = passes.reduce((total, pass) => total + pass.read, 0);
        if (read > 0) {
          const last = passes[passes.length - 1];
          log.info({ loop: 'projector', events: read, lastSeq: last?.lastSeq }, 'projected events');
        }
      },
      onError: (error) => log.error({ loop: 'projector', err: error }, 'projector tick failed'),
    }),
    new Periodic({
      name: 'reaper',
      intervalMs: deps.reaperIntervalMs,
      tick: async () => {
        const outcome = await queue.reap({ now: deps.clock.now() });
        for (const job of outcome.requeued) {
          log.warn(
            { loop: 'reaper', jobId: job.jobId, taskId: job.taskId, nodeId: job.nodeId },
            'lease expired; job re-queued',
          );
        }
        for (const job of outcome.deadLettered) {
          log.error(
            { loop: 'reaper', jobId: job.id, taskId: job.taskId, nodeId: job.nodeId },
            'lease expired at the attempt ceiling; job dead-lettered',
          );
        }
      },
      onError: (error) => log.error({ loop: 'reaper', err: error }, 'reaper tick failed'),
    }),
  ];

  const projectorPosition = async (): Promise<WorkerStatus['projector']> => {
    try {
      const row = await sql<{ cursor: string | null; head: string | null }>`
        SELECT (SELECT last_seq FROM projection_cursors WHERE name = ${PROJECTOR_CURSOR})::text AS cursor,
               (SELECT max(seq) FROM events)::text AS head
      `.execute(deps.projectorDb);
      const cursor = Number(row.rows[0]?.cursor ?? 0);
      const headSeq = Number(row.rows[0]?.head ?? 0);
      return { cursor, headSeq, lag: Math.max(0, headSeq - cursor) };
    } catch {
      return undefined;
    }
  };

  return {
    start: () => {
      log.info(
        { workerId: deps.workerId, loops: loops.map((loop) => loop.status().name) },
        'worker started; claim loop and edge-outbox drain are not enabled until RV-4/RV-5',
      );
      for (const loop of loops) loop.start();
    },
    stop: async () => {
      await Promise.all(loops.map((loop) => loop.stop()));
    },
    runOnce: async () => {
      for (const loop of loops) await loop.runOnce();
    },
    status: async () => {
      const statuses = loops.map((loop) => loop.status());
      return {
        workerId: deps.workerId,
        ready: statuses.every(
          (loop) => loop.lastSuccessAt !== undefined && loop.consecutiveFailures < UNREADY_AFTER_FAILURES,
        ),
        loops: statuses,
        projector: await projectorPosition(),
      };
    },
  };
};
