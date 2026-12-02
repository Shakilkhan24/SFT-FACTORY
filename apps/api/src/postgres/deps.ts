// Wire every API port to Postgres. This is the production composition root's
// data half; `main.ts` adds the process concerns (config, logging, signals).
import { randomBytes } from 'node:crypto';

import { systemClock, type Clock } from '@factory/contracts';
import {
  createDatabase,
  defaultRedactionPolicy,
  PostgresEventLog,
  redactorFor,
  type FactoryDatabase,
  type Kysely,
} from '@factory/store';

import type { AppDeps } from '../app.js';
import type { ApiConfig } from '../config.js';
import { FixedWindowRateLimiter } from '../rate-limit.js';

import { PostgresApprovalPort } from './approvals.js';
import { PostgresEventSink, PostgresStreamSource } from './events.js';
import { PostgresInspectionPort } from './inspection.js';
import { PostgresIntentIntake } from './intake.js';
import { PostgresInterventionPort } from './intervention.js';
import { DefinitionNeedsScm, NoReviewsYet } from './not-yet.js';
import {
  ConfiguredAllowList,
  PostgresIdempotencyStore,
  PostgresKillSwitch,
  PostgresSessionStore,
  PostgresTokenStore,
} from './stores.js';
import { createUnitOfWork } from './unit-of-work.js';

/** An opaque, unguessable id: 128 bits of randomness, hex-encoded. */
const opaqueId = (): string => randomBytes(16).toString('hex');

export interface PostgresApi {
  readonly deps: AppDeps;
  readonly db: Kysely<FactoryDatabase>;
  /** Is the database reachable? Used by readiness. */
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export const createPostgresApi = (config: ApiConfig, clock: Clock = systemClock): PostgresApi => {
  const db = createDatabase({
    connectionString: config.databaseUrl,
    role: 'factory_app',
    mode: config.roleMode,
    max: config.poolMax,
  });
  const uow = createUnitOfWork(db);
  const eventLog = new PostgresEventLog({
    db,
    redactor: redactorFor(defaultRedactionPolicy()),
    now: () => clock.now(),
  });

  const deps: AppDeps = {
    api: {
      clock,
      nextId: opaqueId,
      events: new PostgresEventSink(eventLog, uow),
      stream: new PostgresStreamSource(uow),
      sessions: new PostgresSessionStore(uow, opaqueId),
      tokens: new PostgresTokenStore(uow),
      allowList: new ConfiguredAllowList(config.allowedLogins),
      killSwitch: new PostgresKillSwitch(uow),
      intents: new PostgresIntentIntake(uow, clock, {
        workflow: config.defaultWorkflow,
        budgetUsdMicros: config.defaultTaskBudgetUsdMicros,
        maxBudgetUsdMicros: config.maxTaskBudgetUsdMicros,
      }),
      approvals: new PostgresApprovalPort(uow),
      reviews: new NoReviewsYet(),
      inspection: new PostgresInspectionPort(uow),
      intervention: new PostgresInterventionPort({
        db,
        eventLog,
        uow,
        clock,
        approvers: config.allowedLogins,
      }),
      definition: new DefinitionNeedsScm(),
    },
    idempotency: new PostgresIdempotencyStore(uow),
    rateLimiter: new FixedWindowRateLimiter(),
    nextRequestId: () => `req_${opaqueId()}`,
    unitOfWork: (work) => uow.run(work),
  };

  return {
    deps,
    db,
    ping: async () => {
      try {
        await db.selectFrom('kill_switch').select('id').limit(1).execute();
        return true;
      } catch {
        return false;
      }
    },
    close: () => db.destroy(),
  };
};
