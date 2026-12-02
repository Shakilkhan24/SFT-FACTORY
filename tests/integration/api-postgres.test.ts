/**
 * The access-point API on real Postgres (revival plan RV-3).
 *
 * Builds the production composition (`createPostgresApi`) against a migrated
 * throwaway database and drives it over HTTP. These are the properties that
 * only hold, or only fail, with a real database: transactions, role grants,
 * compare-and-set updates, and state that survives the process.
 */
import { createHash } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../../apps/api/src/app.ts';
import type { ApiConfig } from '../../apps/api/src/config.ts';
import { createPostgresApi, type PostgresApi } from '../../apps/api/src/postgres/deps.ts';
import {
  createDatabase,
  destroyDatabase,
  migrate,
  type FactoryDatabase,
  type Kysely,
} from '../../packages/store/src/index.ts';
import { createEventLogHarness, migrationsDir, type EventLogHarness } from '../helpers/eventlog.ts';
import { postgresAvailable } from '../helpers/integration.ts';

const available = await postgresAvailable();

const TOKEN = 'fac_integration-test-token-0123456789';
const tokenHash = (token: string): string =>
  `sha256:${createHash('sha256').update(token).digest('hex')}`;

const config = (databaseUrl: string): ApiConfig => ({
  databaseUrl,
  roleMode: 'assume',
  poolMax: 5,
  host: '127.0.0.1',
  port: 0,
  allowedLogins: ['owner'],
  defaultWorkflow: 'feature',
  defaultTaskBudgetUsdMicros: 5_000_000,
  maxTaskBudgetUsdMicros: 50_000_000,
  shutdownGraceMs: 1_000,
  logLevel: 'fatal',
});

const INTENT = {
  repo: 'owner/sandbox',
  source: {
    kind: 'manual',
    title: 'Add a badge',
    body: 'Show the build status',
  },
};

let harness: EventLogHarness;
let owner: Kysely<FactoryDatabase>;
let api: PostgresApi;
let app: FastifyInstance;
let keyCounter = 0;

const post = (url: string, payload: unknown, key = `k-${String((keyCounter += 1))}`) =>
  app.inject({
    method: 'POST',
    url,
    payload: payload as Record<string, unknown>,
    headers: { authorization: `Bearer ${TOKEN}`, 'idempotency-key': key },
  });

const get = (url: string) =>
  app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${TOKEN}` },
  });

const count = async (table: 'tasks' | 'events'): Promise<number> => {
  const row = await owner
    .selectFrom(table)
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
};

const applyDefinition = async (): Promise<void> => {
  await harness.pg.psqlAs(
    'factory_applier',
    `INSERT INTO definition_versions (sha, bundle_sha256, bundle, applied_by, active)
     VALUES ('${'1'.repeat(40)}', decode(repeat('ab', 32), 'hex'), '{}'::jsonb, 'test', true)`,
  );
};

describe.skipIf(!available)('RV-3 · the API on Postgres', () => {
  beforeAll(async () => {
    harness = await createEventLogHarness('factory_t1_rv3_api');
    owner = harness.db;
    await owner
      .insertInto('cli_tokens')
      .values({
        id: 'tok_test',
        token_hash: tokenHash(TOKEN),
        login: 'owner',
        scopes: ['define-intent', 'inspect', 'intervene', 'approve'],
        expires_at: new Date(Date.now() + 86_400_000),
        created_by: 'test',
      })
      .execute();
    api = createPostgresApi(config(harness.pg.superuserUrl));
    app = await buildApp(api.deps);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await api?.close();
    await harness?.destroy();
  });

  beforeEach(async () => {
    await owner.updateTable('kill_switch').set({ engaged: false }).where('id', '=', 1).execute();
  });

  it('refuses an intent while no definition is applied, and leaves nothing behind', async () => {
    const response = await post('/v1/intents', INTENT);
    expect(response.statusCode).toBe(409);
    expect(response.json<{ detail: string }>().detail).toContain(
      'no factory definition is applied',
    );
    expect(await count('tasks')).toBe(0);
    expect(await count('events')).toBe(0);
  });

  it('records an intent as a DRAFT task at autonomy 0 with its event, atomically', async () => {
    await applyDefinition();
    const response = await post('/v1/intents', INTENT, 'intent-1');
    expect(response.statusCode).toBe(202);
    const { taskId } = response.json<{ taskId: string }>();
    expect(taskId).toMatch(/^tsk_/);

    const task = await owner
      .selectFrom('tasks')
      .selectAll()
      .where('id', '=', taskId)
      .executeTakeFirstOrThrow();
    expect(task.state).toBe('DRAFT');
    expect(task.autonomy_level).toBe(0);
    expect(task.created_by).toBe('owner');
    expect(task.workflow).toBe('feature');

    const events = await owner
      .selectFrom('events')
      .selectAll()
      .where('aggregate_id', '=', taskId)
      .execute();
    expect(events).toHaveLength(1);
    expect(events[0]?.event_type).toBe('intent.recorded');
    expect(events[0]?.correlation_id).toBe(task.correlation_id);
    expect(events[0]?.payload).toMatchObject({
      repo: 'owner/sandbox',
      workflow: 'feature',
      budgetUsdMicros: 5_000_000,
    });
  });

  it('replays a retried request instead of acting twice', async () => {
    const tasksBefore = await count('tasks');
    const first = await post('/v1/intents', INTENT, 'retry-key');
    const second = await post('/v1/intents', INTENT, 'retry-key');
    expect(second.statusCode).toBe(first.statusCode);
    expect(second.json<unknown>()).toEqual(first.json<unknown>());
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(await count('tasks')).toBe(tasksBefore + 1);
  });

  it('rolls the task back when its event cannot be written', async () => {
    const failing = createPostgresApi(config(harness.pg.superuserUrl));
    const broken = await buildApp({
      ...failing.deps,
      api: {
        ...failing.deps.api,
        events: {
          append: () => Promise.reject(new Error('event log unavailable')),
        },
      },
    });
    const tasksBefore = await count('tasks');
    const response = await broken.inject({
      method: 'POST',
      url: '/v1/intents',
      payload: INTENT,
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'idempotency-key': 'doomed',
      },
    });
    expect(response.statusCode).toBe(500);
    expect(await count('tasks')).toBe(tasksBefore);
    const replay = await owner
      .selectFrom('api_idempotency')
      .select('key')
      .where('key', '=', 'doomed')
      .execute();
    expect(replay).toHaveLength(0);
    await broken.close();
    await failing.close();
  });

  it('refuses a budget above the per-task cap', async () => {
    const response = await post('/v1/intents', {
      ...INTENT,
      budgetUsdMicros: 50_000_001,
    });
    expect(response.statusCode).toBe(400);
  });

  it('serves a new task immediately from the source of truth', async () => {
    const { taskId } = (await post('/v1/intents', INTENT)).json<{
      taskId: string;
    }>();
    const response = await get(`/v1/tasks/${taskId}`);
    expect(response.statusCode).toBe(200);
    expect(response.json<Record<string, unknown>>()).toMatchObject({
      taskId,
      state: 'DRAFT',
      repo: 'owner/sandbox',
    });
    const events = await get(`/v1/tasks/${taskId}/events`);
    expect(events.json<{ items: unknown[] }>().items).toEqual(
      expect.arrayContaining([expect.objectContaining({ eventType: 'intent.recorded' })]),
    );
  });

  it('cancels through the state machine, and refuses an action it has no state for', async () => {
    const { taskId } = (await post('/v1/intents', INTENT)).json<{
      taskId: string;
    }>();
    const paused = await post(`/v1/tasks/${taskId}/pause`, {
      reason: 'look first',
    });
    expect(paused.statusCode).toBe(409);

    const cancelled = await post(`/v1/tasks/${taskId}/cancel`, {
      reason: 'not needed',
    });
    expect(cancelled.statusCode).toBe(200);
    const task = await owner
      .selectFrom('tasks')
      .select('state')
      .where('id', '=', taskId)
      .executeTakeFirstOrThrow();
    expect(task.state).toBe('ABANDONED');

    const again = await post(`/v1/tasks/${taskId}/cancel`, { reason: 'twice' });
    expect(again.statusCode).toBe(409);
  });

  it('decides an approval once: the second decision loses', async () => {
    const { taskId } = (await post('/v1/intents', INTENT)).json<{
      taskId: string;
    }>();
    await owner
      .insertInto('approvals')
      .values({
        id: 'apr_once',
        task_id: taskId,
        type: 'plan',
        artefact_kind: 'plan',
        artefact_ref: 'plan://1',
        artefact_sha256: Buffer.alloc(32, 1),
        approvers: ['owner'],
        status: 'requested',
        expires_at: new Date(Date.now() + 3_600_000),
      })
      .execute();
    const first = await api.deps.api.approvals.decide('apr_once', {
      decision: 'grant',
      identity: 'owner',
    });
    const second = await api.deps.api.approvals.decide('apr_once', {
      decision: 'refuse',
      identity: 'owner',
    });
    expect(first).toEqual({
      ok: true,
      value: { id: 'apr_once', status: 'granted' },
    });
    expect(second.ok).toBe(false);
  });

  it('an engaged kill switch makes the process not ready and refuses intake', async () => {
    await owner.updateTable('kill_switch').set({ engaged: true }).where('id', '=', 1).execute();
    expect((await app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(503);
    expect((await post('/v1/intents', INTENT)).statusCode).toBe(503);
  });

  it('a revoked token is refused', async () => {
    await owner
      .updateTable('cli_tokens')
      .set({ revoked_at: new Date() })
      .where('id', '=', 'tok_test')
      .execute();
    expect((await get('/v1/tasks')).statusCode).toBe(401);
    await owner
      .updateTable('cli_tokens')
      .set({ revoked_at: null })
      .where('id', '=', 'tok_test')
      .execute();
  });

  it('concurrent migration runs serialise on the advisory lock', async () => {
    const connect = () =>
      createDatabase({
        connectionString: harness.pg.superuserUrl,
        role: 'factory_owner',
        mode: 'assume',
        max: 2,
      });
    const a = connect();
    const b = connect();
    const [first, second] = await Promise.all([
      migrate(a, migrationsDir),
      migrate(b, migrationsDir),
    ]);
    expect(first.applied).toEqual([]);
    expect(second.applied).toEqual([]);
    await destroyDatabase(a);
    await destroyDatabase(b);
  });
});
