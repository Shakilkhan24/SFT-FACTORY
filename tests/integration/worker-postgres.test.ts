/**
 * The worker on real Postgres, and the API and worker together
 * (revival plan RV-3).
 *
 * The chain under test is the one the dashboard depends on: an intent
 * recorded through the API becomes an event; the worker's projector folds
 * it into `task_current`; the API's task list and overview then show it.
 */
import { createHash } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../../apps/api/src/app.ts';
import { createPostgresApi, type PostgresApi } from '../../apps/api/src/postgres/deps.ts';
import { createWorker, type Worker, type WorkerLogger } from '../../apps/worker/src/worker.ts';
import { createDatabase, destroyDatabase, type FactoryDatabase, type Kysely } from '../../packages/store/src/index.ts';
import { createEventLogHarness, type EventLogHarness } from '../helpers/eventlog.ts';
import { postgresAvailable } from '../helpers/integration.ts';

const available = await postgresAvailable();

const TOKEN = 'fac_worker-integration-token-0123456789';

const silent: WorkerLogger & { readonly lines: string[] } = {
  lines: [],
  info(_fields, message) {
    this.lines.push(message);
  },
  warn(_fields, message) {
    this.lines.push(message);
  },
  error(_fields, message) {
    this.lines.push(message);
  },
};

describe.skipIf(!available)('RV-3 · the worker on Postgres', () => {
  let harness: EventLogHarness;
  let api: PostgresApi;
  let app: FastifyInstance;
  let projectorDb: Kysely<FactoryDatabase>;
  let appDb: Kysely<FactoryDatabase>;
  let worker: Worker;

  beforeAll(async () => {
    harness = await createEventLogHarness('factory_t1_rv3_worker');
    await harness.db
      .insertInto('cli_tokens')
      .values({
        id: 'tok_worker',
        token_hash: `sha256:${createHash('sha256').update(TOKEN).digest('hex')}`,
        login: 'owner',
        scopes: ['define-intent', 'inspect'],
        expires_at: new Date(Date.now() + 86_400_000),
        created_by: 'test',
      })
      .execute();
    await harness.pg.psqlAs(
      'factory_applier',
      `INSERT INTO definition_versions (sha, bundle_sha256, bundle, applied_by, active)
       VALUES ('${'2'.repeat(40)}', decode(repeat('cd', 32), 'hex'), '{}'::jsonb, 'test', true)`,
    );
    api = createPostgresApi({
      databaseUrl: harness.pg.superuserUrl,
      roleMode: 'assume',
      poolMax: 4,
      host: '127.0.0.1',
      port: 0,
      allowedLogins: ['owner'],
      defaultWorkflow: 'feature',
      defaultTaskBudgetUsdMicros: 5_000_000,
      maxTaskBudgetUsdMicros: 50_000_000,
      shutdownGraceMs: 1_000,
      logLevel: 'fatal',
    });
    app = await buildApp(api.deps);
    const connect = (role: 'factory_projector' | 'factory_app') =>
      createDatabase({ connectionString: harness.pg.superuserUrl, role, mode: 'assume', max: 2 });
    projectorDb = connect('factory_projector');
    appDb = connect('factory_app');
    worker = createWorker({
      projectorDb,
      appDb,
      clock: { now: () => new Date().toISOString() },
      log: silent,
      workerId: 'test-worker',
      projectorIntervalMs: 1_000,
      reaperIntervalMs: 1_000,
    });
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
    await app?.close();
    await api?.close();
    if (projectorDb !== undefined) await destroyDatabase(projectorDb);
    if (appDb !== undefined) await destroyDatabase(appDb);
    await harness?.destroy();
  });

  const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) =>
    app.inject({
      method,
      url,
      ...(payload === undefined ? {} : { payload }),
      headers: {
        authorization: `Bearer ${TOKEN}`,
        ...(method === 'POST' ? { 'idempotency-key': `k-${url}-${String(Date.now())}` } : {}),
      },
    });

  it('is not ready until each loop has succeeded once', async () => {
    expect((await worker.status()).ready).toBe(false);
    await worker.runOnce();
    expect((await worker.status()).ready).toBe(true);
  });

  it('projects an intent recorded through the API into the views the dashboard reads', async () => {
    const recorded = await call('POST', '/v1/intents', {
      repo: 'owner/sandbox',
      source: { kind: 'manual', title: 'Add a badge', body: 'Show the build status' },
    });
    expect(recorded.statusCode).toBe(202);
    const { taskId } = recorded.json<{ taskId: string }>();

    const before = await call('GET', '/v1/tasks');
    expect(before.json<{ items: { taskId: string }[] }>().items.map((item) => item.taskId)).not.toContain(taskId);

    await worker.runOnce();

    const after = await call('GET', '/v1/tasks');
    expect(after.json<{ items: { taskId: string; state: string }[] }>().items).toEqual(
      expect.arrayContaining([expect.objectContaining({ taskId, state: 'DRAFT' })]),
    );
    const status = await worker.status();
    expect(status.projector).toMatchObject({ lag: 0 });
    expect(status.projector?.cursor).toBeGreaterThan(0);
  });

  it('re-queues a job whose lease expired, and dead-letters one at its attempt ceiling', async () => {
    const { taskId } = (
      await call('POST', '/v1/intents', {
        repo: 'owner/sandbox',
        source: { kind: 'manual', title: 'Lease test', body: 'A job whose worker died' },
      })
    ).json<{ taskId: string }>();
    const past = new Date(Date.now() - 60_000);
    const inserted = await harness.db
      .insertInto('jobs')
      .values([
        {
          task_id: taskId,
          kind: 'node',
          status: 'leased',
          lease_owner: 'dead-worker',
          lease_expires_at: past,
          attempt: 1,
          max_attempts: 3,
          idempotency_key: `${taskId}:retry`,
        },
        {
          task_id: taskId,
          kind: 'node',
          status: 'leased',
          lease_owner: 'dead-worker',
          lease_expires_at: past,
          attempt: 3,
          max_attempts: 3,
          idempotency_key: `${taskId}:ceiling`,
        },
      ])
      .returning(['id', 'idempotency_key'])
      .execute();

    await worker.runOnce();

    const rows = await harness.db
      .selectFrom('jobs')
      .select(['id', 'status', 'lease_owner'])
      .where('id', 'in', inserted.map((row) => row.id))
      .execute();
    const byKey = (key: string) => {
      const id = inserted.find((row) => row.idempotency_key === key)?.id;
      return rows.find((row) => row.id === id);
    };
    // The re-queued job gets a fresh attempt key; the row is matched by id.
    expect(byKey(`${taskId}:retry`)).toMatchObject({ status: 'ready', lease_owner: null });
    expect(byKey(`${taskId}:ceiling`)).toMatchObject({ status: 'dead', lease_owner: null });
    expect(silent.lines).toContain('lease expired; job re-queued');
    expect(silent.lines).toContain('lease expired at the attempt ceiling; job dead-lettered');
  });

  it('keeps the projector to its own grants: it cannot write tasks', async () => {
    await expect(
      projectorDb.updateTable('tasks').set({ state: 'ABANDONED' }).where('id', '=', 'none').execute(),
    ).rejects.toThrow(/permission denied/);
  });
});
