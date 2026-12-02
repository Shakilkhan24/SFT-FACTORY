/**
 * The API as an operator runs it: the built `apps/api/dist/main.js` as its
 * own process (revival plan RV-3).
 *
 * `api-postgres.test.ts` proves the composition in-process. This proves what
 * only the process can show: it refuses a bad configuration before
 * listening, it never writes a credential to its log, and SIGTERM lets it
 * stop cleanly instead of being killed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEventLogHarness, type EventLogHarness } from '../helpers/eventlog.ts';
import { postgresAvailable } from '../helpers/integration.ts';

const available = await postgresAvailable();
const repoRoot = join(import.meta.dirname, '..', '..');
const mainJs = join(repoRoot, 'apps', 'api', 'dist', 'main.js');

/** The sysexits code main.ts uses for a bad configuration. */
const EXIT_CONFIG = 78;

const TOKEN = 'fac_process-test-token-must-never-be-logged';

interface Running {
  readonly child: ChildProcess;
  readonly output: () => string;
  readonly exited: Promise<number | null>;
}

const start = (env: Record<string, string>): Running => {
  if (!existsSync(mainJs)) {
    throw new Error(`${mainJs} is missing: run \`pnpm typecheck\` (tsc --build) first`);
  }
  const child = spawn(process.execPath, [mainJs], {
    cwd: repoRoot,
    env: { PATH: process.env['PATH'] ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, output: () => output, exited };
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

const waitForReady = async (base: string, running: Running): Promise<void> => {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/readyz`);
      if (response.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`the API never became ready:\n${running.output()}`);
};

describe('RV-3 · the API process', () => {
  it('refuses to start on a bad configuration, naming every problem', async () => {
    const running = start({ FACTORY_API_PORT: 'eighty' });
    expect(await running.exited).toBe(EXIT_CONFIG);
    expect(running.output()).toContain('FACTORY_APP_DATABASE_URL');
    expect(running.output()).toContain('FACTORY_ALLOWED_LOGINS');
    expect(running.output()).toContain('FACTORY_API_PORT');
  });

  describe.skipIf(!available)('against a database', () => {
    let harness: EventLogHarness;
    let running: Running;
    let base: string;

    beforeAll(async () => {
      harness = await createEventLogHarness('factory_t1_rv3_process');
      await harness.db
        .insertInto('cli_tokens')
        .values({
          id: 'tok_process',
          token_hash: `sha256:${createHash('sha256').update(TOKEN).digest('hex')}`,
          login: 'owner',
          scopes: ['inspect'],
          expires_at: new Date(Date.now() + 86_400_000),
          created_by: 'test',
        })
        .execute();
      const port = await freePort();
      base = `http://127.0.0.1:${String(port)}`;
      running = start({
        FACTORY_APP_DATABASE_URL: harness.pg.superuserUrl,
        FACTORY_DB_ROLE_MODE: 'assume',
        FACTORY_ALLOWED_LOGINS: 'owner',
        FACTORY_API_PORT: String(port),
        FACTORY_SHUTDOWN_GRACE_MS: '5000',
        LOG_LEVEL: 'info',
      });
      await waitForReady(base, running);
    }, 60_000);

    afterAll(async () => {
      if (running.child.exitCode === null) running.child.kill('SIGKILL');
      await harness?.destroy();
    });

    it('serves an authenticated read and never logs the credential', async () => {
      const response = await fetch(`${base}/v1/tasks`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(response.status).toBe(200);
      const refused = await fetch(`${base}/v1/tasks`, {
        headers: { authorization: `Bearer ${TOKEN}-wrong` },
      });
      expect(refused.status).toBe(401);
      expect(running.output()).not.toContain(TOKEN);
      expect(running.output()).toContain('"reqId":"req_');
    });

    it('stops cleanly on SIGTERM', async () => {
      running.child.kill('SIGTERM');
      expect(await running.exited).toBe(0);
      expect(running.output()).toContain('shutting down');
    });
  });
});
