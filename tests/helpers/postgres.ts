/**
 * A throwaway PostgreSQL database per test file, on whatever cluster
 * `FACTORY_TEST_PG_URL` points at (compose, a CI service container, or a
 * native install). A mocked database would prove nothing about privileges or
 * triggers, so these suites need a real server.
 *
 * The harness never touches a database it did not create: names must start
 * with `factory_t1_`.
 *
 * SQL is delivered with `psql -f` from a temp file so multi-statement
 * scripts and dollar-quoting behave exactly as they do in migrations.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { TEST_PG_URL } from './integration.ts';

const execFileAsync = promisify(execFile);

const base = new URL(TEST_PG_URL);

/** The superuser the harness connects as. */
const SUPERUSER = decodeURIComponent(base.username || 'factory');

/** The password of the dev/test cluster (fixed, non-secret). */
const PASSWORD = decodeURIComponent(base.password || 'factory');

/** The maintenance database used to create and drop test databases. */
const HOST_DB = base.pathname.replace(/^\//, '') || 'postgres';

/** The prefix for every database this harness creates. */
const DB_PREFIX = 'factory_t1_';

/** A connection URL for `user` on `database`, same host and port as the base. */
const urlOf = (user: string, database: string): string => {
  const url = new URL(TEST_PG_URL);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(PASSWORD);
  url.pathname = `/${database}`;
  return url.toString();
};

/**
 * Every role the DDL expects. The pack names them normatively; the harness
 * creates them so the tests do not depend on the cluster's state.
 */
export const DDL_ROLES = [
  'factory_owner',
  'factory_app',
  'factory_projector',
  'factory_applier',
  'factory_edge',
  'factory_readonly',
] as const;

export interface Postgres {
  /** The database name. */
  readonly database: string;
  /** A connection string for the superuser. */
  readonly superuserUrl: string;
  /** A connection string for a role. */
  readonly urlFor: (role: string) => string;
  /** Run a statement as the superuser and return the trimmed output. */
  readonly psql: (sql: string) => Promise<string>;
  /** Run a statement as `factory_owner` — the role that owns the schema. */
  readonly psqlAsOwner: (sql: string) => Promise<string>;
  /** Run a statement as a role and return the trimmed output, errors included. */
  readonly psqlAs: (role: string, sql: string) => Promise<string>;
  /** Drop the database. */
  readonly destroy: () => Promise<void>;
}

/**
 * Run `psql` as the superuser against `database` and return stdout+stderr.
 * A SQL error is returned as text (psql prints `ERROR:`), not thrown —
 * several tests assert on the error message.
 */
const runPsql = async (
  database: string,
  sql: string,
  options: { readonly onErrorStop?: boolean } = {},
): Promise<string> => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-ddl-'));
  const file = join(dir, 'statement.sql');
  writeFileSync(file, sql, 'utf8');
  const args = [urlOf(SUPERUSER, database), '-tA', '-q'];
  if (options.onErrorStop === true) {
    args.push('-v', 'ON_ERROR_STOP=1');
  }
  args.push('-f', file);
  try {
    const { stdout, stderr } = await execFileAsync('psql', args, { encoding: 'utf8' });
    return `${stdout}${stderr}`.trim();
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    return `${failure.stdout ?? ''}${failure.stderr ?? ''}${failure.message ?? ''}`.trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * Create a throwaway database with the five runtime roles and the owner role.
 */
export const createPostgres = async (name: string): Promise<Postgres> => {
  if (!name.startsWith(DB_PREFIX)) {
    throw new Error(
      `refusing to create a database named "${name}" — the harness only creates names starting with "${DB_PREFIX}"`,
    );
  }

  // Roles are cluster-wide, so they are created once and reused.
  await runPsql(
    HOST_DB,
    `DO $$
     DECLARE r text;
     BEGIN
       FOREACH r IN ARRAY ARRAY[${DDL_ROLES.map((role) => `'${role}'`).join(', ')}]
       LOOP
         IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
           EXECUTE format('CREATE ROLE %I NOLOGIN', r);
         END IF;
       END LOOP;
     END $$;`,
  );

  await runPsql(HOST_DB, `DROP DATABASE IF EXISTS ${name}`);
  await runPsql(HOST_DB, `CREATE DATABASE ${name} OWNER factory_owner`);

  const superuserUrl = urlOf(SUPERUSER, name);

  return {
    database: name,
    superuserUrl,
    urlFor: (role: string) => urlOf(role, name),
    psql: (sql: string) =>
      runPsql(name, `SET search_path TO factory, public;\n${sql}`),
    psqlAsOwner: (sql: string) =>
      runPsql(
        name,
        `SET search_path TO factory, public;\nSET ROLE factory_owner;\n${sql}`,
      ),
    psqlAs: (role: string, sql: string) =>
      runPsql(
        name,
        `SET search_path TO factory, public;\nSET ROLE ${role};\n${sql}`,
      ),
    destroy: async () => {
      await runPsql(HOST_DB, `DROP DATABASE IF EXISTS ${name}`);
    },
  };
};

/**
 * Whether a `psql` result reports an error.
 *
 * `psql` prints `ERROR:  <message>` on stderr for a SQL error. The check
 * matches that exact form so that a *notice* (which psql also prefixes with
 * `NOTICE:`) is not mistaken for a failure — the pack's DDL emits
 * `NOTICE: schema "factory" already exists, skipping` on a re-run, and that
 * is not an error.
 */
export const isError = (output: string): boolean => /\bERROR:/i.test(output);

/**
 * Whether a `psql` result reports a permission failure.
 */
export const isPermissionDenied = (output: string): boolean =>
  /permission denied/i.test(output);
