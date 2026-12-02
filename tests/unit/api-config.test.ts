/**
 * `api-config` — the API process reads its configuration once, at start,
 * and refuses to listen on a bad one (revival plan RV-3).
 *
 * A misconfiguration must stop the process with every problem named, not
 * surface later as a 500 on some unlucky request.
 */
import { describe, expect, it } from 'vitest';

import { LOG_REDACT_PATHS, readConfig } from '../../apps/api/src/config.ts';

const minimal = {
  FACTORY_APP_DATABASE_URL: 'postgresql://factory_app@db:5432/factory',
  FACTORY_ALLOWED_LOGINS: 'alice',
};

describe('the API configuration', () => {
  it('fills safe defaults around the two required settings', () => {
    const result = readConfig(minimal);
    expect(result).toEqual({
      ok: true,
      config: {
        databaseUrl: minimal.FACTORY_APP_DATABASE_URL,
        roleMode: 'direct',
        poolMax: 10,
        host: '127.0.0.1',
        port: 3001,
        allowedLogins: ['alice'],
        defaultWorkflow: 'feature',
        defaultTaskBudgetUsdMicros: 5_000_000,
        maxTaskBudgetUsdMicros: 50_000_000,
        shutdownGraceMs: 10_000,
        logLevel: 'info',
      },
    });
  });

  it('binds to loopback unless told otherwise', () => {
    const result = readConfig(minimal);
    expect(result.ok && result.config.host).toBe('127.0.0.1');
  });

  it('names every problem at once', () => {
    const result = readConfig({ FACTORY_API_PORT: 'eighty', LOG_LEVEL: 'loud' });
    expect(result.ok).toBe(false);
    const problems = result.ok ? [] : result.problems.join('\n');
    expect(problems).toContain('FACTORY_APP_DATABASE_URL');
    expect(problems).toContain('FACTORY_ALLOWED_LOGINS');
    expect(problems).toContain('FACTORY_API_PORT');
    expect(problems).toContain('LOG_LEVEL');
  });

  it('parses the allow-list, trimming blanks, and refuses an empty one', () => {
    const parsed = readConfig({ ...minimal, FACTORY_ALLOWED_LOGINS: ' alice, bob ,,' });
    expect(parsed.ok && parsed.config.allowedLogins).toEqual(['alice', 'bob']);
    expect(readConfig({ ...minimal, FACTORY_ALLOWED_LOGINS: ' , ' }).ok).toBe(false);
  });

  it('refuses a database setting that is not a URL', () => {
    expect(readConfig({ ...minimal, FACTORY_APP_DATABASE_URL: 'factory' }).ok).toBe(false);
  });

  it('refuses a negative or fractional number', () => {
    expect(readConfig({ ...minimal, FACTORY_DB_POOL_MAX: '-1' }).ok).toBe(false);
    expect(readConfig({ ...minimal, FACTORY_DB_POOL_MAX: '2.5' }).ok).toBe(false);
  });

  it('refuses a default task budget above the cap it is meant to sit under', () => {
    const result = readConfig({
      ...minimal,
      FACTORY_DEFAULT_TASK_BUDGET_USD_MICROS: '60000000',
      FACTORY_MAX_TASK_BUDGET_USD_MICROS: '50000000',
    });
    expect(result).toEqual({
      ok: false,
      problems: [
        'FACTORY_DEFAULT_TASK_BUDGET_USD_MICROS: must not exceed FACTORY_MAX_TASK_BUDGET_USD_MICROS',
      ],
    });
  });

  it('only accepts a role mode it knows', () => {
    expect(readConfig({ ...minimal, FACTORY_DB_ROLE_MODE: 'assume' }).ok).toBe(true);
    expect(readConfig({ ...minimal, FACTORY_DB_ROLE_MODE: 'superuser' }).ok).toBe(false);
  });

  it('redacts every credential-bearing header the API accepts or sets', () => {
    expect(LOG_REDACT_PATHS).toEqual(
      expect.arrayContaining([
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
      ]),
    );
  });
});
