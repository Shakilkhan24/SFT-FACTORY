/**
 * `factory doctor`'s deployment checks on real Postgres (revival plan RV-3).
 *
 * Each check is proved by making it fail for the reason it names: a check
 * that only ever passed would be indistinguishable from no check.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildDoctorChecks } from '../../apps/cli/src/doctor-checks.ts';
import { runDoctor } from '../../apps/cli/src/doctor.ts';
import { PostgresEventLog } from '../../packages/store/src/index.ts';
import { createEventLogHarness, insertTask, migrationsDir, type EventLogHarness } from '../helpers/eventlog.ts';
import { postgresAvailable } from '../helpers/integration.ts';

const available = await postgresAvailable();

describe.skipIf(!available)('RV-3 · factory doctor, deployment checks', () => {
  let harness: EventLogHarness;

  beforeAll(async () => {
    harness = await createEventLogHarness('factory_t1_rv3_doctor');
  }, 120_000);

  afterAll(async () => {
    await harness?.destroy();
  });

  const doctor = async (extra: { apiUrl?: string; fetch?: typeof fetch; now?: () => Date } = {}) => {
    const result = await runDoctor({
      checks: buildDoctorChecks({
        connectionString: harness.pg.superuserUrl,
        migrationsDir,
        mode: 'assume',
        ...extra,
      }).filter((check) => check.name !== 'schemas'),
    });
    return { ...result, text: result.lines.join('\n') };
  };

  it('passes on a healthy, freshly migrated database', async () => {
    const result = await doctor();
    expect(result.text).toContain('ok    roles');
    expect(result.text).toContain('ok    projector');
    expect(result.text).toContain('ok    kill-switch');
    expect(result.text).not.toContain('api');
    expect(result.exitCode).toBe(0);
  });

  it('fails when an event has gone unprojected past the threshold, and says to check the worker', async () => {
    await insertTask(harness.db, 'tsk_doctor_stale');
    await new PostgresEventLog({ db: harness.db }).append([
      {
        eventType: 'intent.recorded',
        aggregate: { kind: 'task', id: 'tsk_doctor_stale', version: 0 },
        correlationId: 'tsk_doctor_stale',
        actor: { kind: 'human', id: 'owner' },
        authority: { basis: 'human-access-point' },
        subject: {},
        payload: { source: 'manual', repo: 'org/repo' },
        context: { items: [] },
      },
    ]);
    const fresh = await doctor();
    expect(fresh.text).toContain('ok    projector');

    const later = await doctor({ now: () => new Date(Date.now() + 5 * 60_000) });
    expect(later.exitCode).toBe(1);
    expect(later.text).toContain('FAIL  projector');
    expect(later.text).toContain('is the worker running?');
  });

  it('reports an engaged kill switch without failing, and fails on a missing row', async () => {
    await harness.db
      .updateTable('kill_switch')
      .set({ engaged: true, engaged_by: 'owner', reason: 'maintenance' })
      .where('id', '=', 1)
      .execute();
    const engaged = await doctor();
    expect(engaged.text).toContain('ENGAGED by owner: maintenance');
    expect(engaged.text).toContain('ok    kill-switch');

    await harness.pg.psql('DELETE FROM factory.kill_switch');
    const missing = await doctor();
    expect(missing.text).toContain('FAIL  kill-switch');
    await harness.pg.psql('INSERT INTO factory.kill_switch (id) VALUES (1)');
  });

  it('fails when a runtime role can log in directly', async () => {
    const database = harness.pg.database;
    // Roles are cluster-wide, so use a role only this test touches and put it back.
    await harness.pg.psql('ALTER ROLE factory_readonly LOGIN');
    try {
      const result = await doctor();
      expect(result.text).toContain('FAIL  roles');
      expect(result.text).toContain('factory_readonly');
    } finally {
      await harness.pg.psql('ALTER ROLE factory_readonly NOLOGIN');
    }
    expect(database).toMatch(/^factory_t1_/);
  });

  it('checks the API only when one is configured, and names what it answered', async () => {
    const ready = await doctor({
      apiUrl: 'http://api.test/',
      fetch: (() => Promise.resolve(new Response('{}', { status: 200 }))) as typeof fetch,
    });
    expect(ready.text).toContain('ok    api');

    const unready = await doctor({
      apiUrl: 'http://api.test',
      fetch: (() => Promise.resolve(new Response('{}', { status: 503 }))) as typeof fetch,
    });
    expect(unready.text).toContain('FAIL  api');
    expect(unready.text).toContain('http://api.test/readyz answered 503');

    const down = await doctor({
      apiUrl: 'http://api.test',
      fetch: (() => Promise.reject(new Error('connect ECONNREFUSED'))) as typeof fetch,
    });
    expect(down.text).toContain('ECONNREFUSED');
  });
});
