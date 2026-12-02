/**
 * `worker-loop` — the worker's configuration and its periodic loop
 * (revival plan RV-3).
 */
import { describe, expect, it, vi } from 'vitest';

import { readWorkerConfig } from '../../apps/worker/src/config.ts';
import { Periodic } from '../../apps/worker/src/periodic.ts';

const app = 'postgresql://factory_app@db:5432/factory';
const projector = 'postgresql://factory_projector@db:5432/factory';

describe('the worker configuration', () => {
  it('needs a projector login in direct mode, because the app role cannot become the projector', () => {
    const result = readWorkerConfig({ FACTORY_APP_DATABASE_URL: app }, 'host-1');
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.problems.join('\n')).toContain('FACTORY_PROJECTOR_DATABASE_URL');
  });

  it('shares one login in assume mode and names the worker after its host by default', () => {
    const result = readWorkerConfig({ FACTORY_APP_DATABASE_URL: app, FACTORY_DB_ROLE_MODE: 'assume' }, 'host-1');
    expect(result.ok && result.config).toMatchObject({
      appDatabaseUrl: app,
      projectorDatabaseUrl: app,
      workerId: 'host-1',
      healthHost: '127.0.0.1',
    });
  });

  it('takes separate logins in direct mode', () => {
    const result = readWorkerConfig(
      { FACTORY_APP_DATABASE_URL: app, FACTORY_PROJECTOR_DATABASE_URL: projector, FACTORY_WORKER_ID: 'w-7' },
      'host-1',
    );
    expect(result.ok && result.config).toMatchObject({ projectorDatabaseUrl: projector, workerId: 'w-7' });
  });

  it('refuses an interval so short it would hammer the database', () => {
    const result = readWorkerConfig(
      { FACTORY_APP_DATABASE_URL: app, FACTORY_DB_ROLE_MODE: 'assume', FACTORY_PROJECTOR_INTERVAL_MS: '0' },
      'host-1',
    );
    expect(result.ok).toBe(false);
  });
});

describe('the periodic loop', () => {
  it('records success and failure, and carries on after a failure', async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const loop = new Periodic({
      name: 'flaky',
      intervalMs: 1_000,
      tick: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('database away')) : Promise.resolve();
      },
      onError: (error) => errors.push(error),
      now: () => new Date('2026-12-02T00:00:00Z'),
    });
    await loop.runOnce();
    expect(loop.status()).toMatchObject({ failures: 1, consecutiveFailures: 1, lastError: 'database away' });
    await loop.runOnce();
    expect(loop.status()).toMatchObject({
      ticks: 2,
      failures: 1,
      consecutiveFailures: 0,
      lastError: undefined,
      lastSuccessAt: '2026-12-02T00:00:00.000Z',
    });
    expect(errors).toHaveLength(1);
  });

  it('never overlaps a tick with the one before it', async () => {
    let active = 0;
    let maxActive = 0;
    const loop = new Periodic({
      name: 'slow',
      intervalMs: 1,
      tick: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
      },
      onError: () => undefined,
    });
    loop.start();
    await Promise.all([loop.runOnce(), loop.runOnce(), loop.runOnce()]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await loop.stop();
    expect(maxActive).toBe(1);
  });

  it('stop() waits for the tick in flight and schedules no more', async () => {
    vi.useRealTimers();
    let finished = false;
    let ticks = 0;
    const loop = new Periodic({
      name: 'draining',
      intervalMs: 5,
      tick: async () => {
        ticks += 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
        finished = true;
      },
      onError: () => undefined,
    });
    loop.start();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await loop.stop();
    expect(finished).toBe(true);
    const after = ticks;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ticks).toBe(after);
    expect(loop.status().running).toBe(false);
  });
});
