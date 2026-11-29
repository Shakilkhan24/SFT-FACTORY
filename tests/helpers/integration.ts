/**
 * One environment policy for every suite that needs a real dependency.
 *
 * - Locally, a missing dependency SKIPS the suite and says so once, with the
 *   command that would make it run.
 * - In CI (`FACTORY_REQUIRE_INTEGRATION=1`), a missing dependency FAILS the
 *   run. A green CI must mean the trust-bearing code actually ran.
 *
 * Postgres is located by URL (`FACTORY_TEST_PG_URL`), never by container
 * name, so the same suites run against compose, a CI service container, or
 * a native install.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Superuser URL of a maintenance database on the test cluster. */
export const TEST_PG_URL =
  process.env['FACTORY_TEST_PG_URL'] ?? 'postgresql://factory:factory@127.0.0.1:5432/factory';

/** Whether this run must exercise every real dependency (set in CI). */
export const integrationRequired = process.env['FACTORY_REQUIRE_INTEGRATION'] === '1';

/** Whether the opt-in Docker data-plane suites should run. */
export const dockerSuitesEnabled = process.env['FACTORY_DOCKER_TESTS'] === '1';

const warned = new Set<string>();

const report = (dependency: string, hint: string): void => {
  if (integrationRequired) {
    throw new Error(
      `FACTORY_REQUIRE_INTEGRATION=1 but ${dependency} is unavailable. ${hint}`,
    );
  }
  if (!warned.has(dependency)) {
    warned.add(dependency);
    process.stderr.write(`\n[integration] SKIPPING ${dependency} suites — ${hint}\n`);
  }
};

let pgProbe: Promise<boolean> | undefined;

/**
 * Whether the test Postgres answers. Resolved once per worker; when CI
 * requires integration and the probe fails, this throws so the file fails.
 */
export const postgresAvailable = async (): Promise<boolean> => {
  pgProbe ??= execFileAsync('psql', [TEST_PG_URL, '-tAqc', 'SELECT 1'], {
    encoding: 'utf8',
    timeout: 10_000,
  }).then(
    ({ stdout }) => stdout.trim() === '1',
    () => false,
  );
  const ok = await pgProbe;
  if (!ok) {
    report(
      'Postgres',
      `no server at FACTORY_TEST_PG_URL (${redact(TEST_PG_URL)}). ` +
        'Start one with `docker compose -f docker-compose.dev.yml up -d postgres` ' +
        'or point FACTORY_TEST_PG_URL at any PostgreSQL 16 superuser URL.',
    );
  }
  return ok;
};

let dockerProbe: Promise<boolean> | undefined;

/** Whether a Docker daemon answers. */
export const dockerAvailable = async (): Promise<boolean> => {
  dockerProbe ??= execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    timeout: 10_000,
  }).then(
    () => true,
    () => false,
  );
  return dockerProbe;
};

/**
 * Whether the opt-in Docker data-plane suites can run. These need the
 * compose dev stack and are not part of the default CI run until the T2
 * sandbox is rebuilt (revival plan RV-5).
 */
export const dockerSuitesReady = async (): Promise<boolean> => {
  if (!dockerSuitesEnabled) {
    if (!warned.has('docker-opt-in')) {
      warned.add('docker-opt-in');
      process.stderr.write(
        '\n[integration] SKIPPING Docker data-plane suites — set FACTORY_DOCKER_TESTS=1 with the compose stack up.\n',
      );
    }
    return false;
  }
  const ok = await dockerAvailable();
  if (!ok) {
    throw new Error('FACTORY_DOCKER_TESTS=1 but no Docker daemon answers.');
  }
  return true;
};

/** Hide the password in a connection URL for log output. */
export const redact = (url: string): string => url.replace(/:\/\/([^:@/]+):[^@]*@/, '://$1:***@');
