// The RV-3 smoke test: a running factory takes an intent from the CLI and
// shows it in the views the dashboard renders.
//
// It drives whatever is running, the way an operator would. It starts
// nothing itself, so the same script checks local processes and the compose
// stack. Nothing in it is a fake: the CLI is the built binary, the API and
// the worker are the built processes, and the database is Postgres.
//
//   FACTORY_SMOKE_API_URL     the API, e.g. http://127.0.0.1:3001
//   FACTORY_SMOKE_WORKER_URL  the worker's health endpoint, e.g. http://127.0.0.1:3002
//   FACTORY_SMOKE_LOGIN       a login on the API's allow-list
//   FACTORY_SMOKE_CLI         JSON argv that runs the CLI, e.g.
//                             ["node","apps/cli/dist/bin.js"] or
//                             ["docker","compose","-f","deploy/compose.yaml","run","--rm","-T","cli"]
//   FACTORY_OWNER_DATABASE_URL, FACTORY_DB_ROLE_MODE
//                             passed to the CLI for `factory token create`, and
//                             used here to seed the active definition
//
// The seed is the one shortcut, and it is deliberate: applying a definition
// needs the SCM check and an approval (INV-5), which arrive with RV-4. Until
// then intake refuses with 409, and the smoke writes the row a real apply
// would write. See docs/decisions.md, "Definition bootstrap".
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { createDatabase, destroyDatabase, sql } from '@factory/store';

const run = promisify(execFile);

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
};

const apiUrl = required('FACTORY_SMOKE_API_URL').replace(/\/+$/, '');
const workerUrl = required('FACTORY_SMOKE_WORKER_URL').replace(/\/+$/, '');
const login = required('FACTORY_SMOKE_LOGIN');
const ownerUrl = required('FACTORY_OWNER_DATABASE_URL');
const roleMode = process.env['FACTORY_DB_ROLE_MODE'] === 'assume' ? 'assume' : 'direct';
const cliArgv: unknown = JSON.parse(required('FACTORY_SMOKE_CLI'));
if (!Array.isArray(cliArgv) || cliArgv.length === 0 || !cliArgv.every((part) => typeof part === 'string')) {
  throw new Error('FACTORY_SMOKE_CLI must be a JSON array of strings');
}
const [cliCommand, ...cliPrefix] = cliArgv;

const configHome = mkdtempSync(join(tmpdir(), 'factory-smoke-'));

const step = (message: string): void => {
  process.stdout.write(`smoke: ${message}\n`);
};

const cli = async (args: readonly string[]): Promise<string> => {
  const { stdout } = await run(cliCommand ?? 'node', [...cliPrefix, ...args], {
    env: {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      FACTORY_API_URL: apiUrl,
      FACTORY_OWNER_DATABASE_URL: ownerUrl,
      FACTORY_DB_ROLE_MODE: roleMode,
    },
    encoding: 'utf8',
  });
  return stdout;
};

const until = async <T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined>): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out after ${String(timeoutMs)}ms waiting for ${what}${lastError === undefined ? '' : `: ${String(lastError)}`}`);
};

const ready = (url: string) => async (): Promise<true | undefined> =>
  (await fetch(`${url}/readyz`)).status === 200 ? true : undefined;

const seedDefinition = async (): Promise<void> => {
  const db = createDatabase({ connectionString: ownerUrl, role: 'factory_owner', mode: roleMode, max: 1 });
  try {
    await sql`
      INSERT INTO definition_versions (sha, bundle_sha256, bundle, applied_by, active)
      SELECT ${'0'.repeat(40)}, sha256('{}'::bytea), '{}'::jsonb, 'smoke-bootstrap', true
      WHERE NOT EXISTS (SELECT 1 FROM definition_versions WHERE active)
    `.execute(db);
  } finally {
    await destroyDatabase(db);
  }
};

try {
  step(`waiting for the API (${apiUrl}) and the worker (${workerUrl})`);
  await until('the API to be ready', 60_000, ready(apiUrl));
  await until('the worker to be ready', 60_000, ready(workerUrl));

  step('doctor');
  // The schemas check compares against a source checkout, which an image does
  // not have; every other check must pass. A run that printed no report at
  // all (the CLI did not start) is a failure, not a pass.
  const doctor = await cli(['doctor']).then(
    (stdout) => ({ stdout, exited: 0 }),
    (error: unknown) => {
      const stdout = (error as { stdout?: unknown }).stdout;
      return { stdout: typeof stdout === 'string' ? stdout : '', exited: 1, error };
    },
  );
  const reported = /check\(s\) (passed|failed)/i.test(doctor.stdout);
  const failures = doctor.stdout.split('\n').filter((line) => /^\s*FAIL\s/.test(line) && !/^\s*FAIL\s+schemas\b/.test(line));
  if (!reported || failures.length > 0) {
    throw new Error(`doctor failed:\n${doctor.stdout}${doctor.exited === 0 ? '' : `\n${String(doctor.error)}`}`);
  }

  step('minting a token and logging in');
  const minted = await cli(['token', 'create', '--login', login, '--scopes', 'define-intent,inspect', '--ttl-days', '1']);
  const token = minted.split('\n').map((line) => line.trim()).find((line) => line.startsWith('fac_'));
  if (token === undefined) throw new Error(`token create printed no token:\n${minted}`);
  await cli(['login', '--token', token]);

  step('seeding the active definition (bootstrap; see the header)');
  await seedDefinition();

  step('recording an intent through the CLI');
  const recorded = await cli([
    'intent', 'create',
    '--repo', 'smoke/sandbox',
    '--title', 'Smoke test intent',
    '--body', 'Recorded by tools/smoke.ts to prove the factory runs end to end.',
  ]);
  const taskId = /tsk_[0-9A-Z]{26}/.exec(recorded)?.[0];
  if (taskId === undefined) throw new Error(`intent create printed no task id:\n${recorded}`);
  step(`recorded ${taskId}`);

  step('waiting for the worker to project it');
  await until(`${taskId} in \`factory tasks ls\``, 30_000, async () =>
    (await cli(['tasks', 'ls'])).includes(taskId) ? true : undefined,
  );
  const overview = await until(`${taskId} in the dashboard overview`, 10_000, async () => {
    const response = await fetch(`${apiUrl}/v1/views/overview`, { headers: { authorization: `Bearer ${token}` } });
    const body = (await response.json()) as { inFlight?: { taskId?: string; state?: string }[] };
    return body.inFlight?.find((item) => item.taskId === taskId);
  });
  if (overview.state !== 'DRAFT') throw new Error(`expected ${taskId} to be DRAFT, found ${String(overview.state)}`);

  step(`passed: ${taskId} is DRAFT in the overview the dashboard renders`);
} finally {
  rmSync(configHome, { recursive: true, force: true });
}
