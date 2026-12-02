/**
 * `factory token create | revoke` on real Postgres (revival plan RV-3).
 *
 * The properties: the plaintext is printed once and never stored; scopes
 * and lifetimes are bounded; a revoked token cannot be revoked "again" in a
 * way that hides a typo.
 */
import { createHash } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runIntentCommand } from '../../apps/cli/src/intent.ts';
import { runTokenCommand, type TokenOptions } from '../../apps/cli/src/token.ts';
import { createEventLogHarness, type EventLogHarness } from '../helpers/eventlog.ts';
import { postgresAvailable } from '../helpers/integration.ts';

const available = await postgresAvailable();

describe.skipIf(!available)('RV-3 · factory token', () => {
  let harness: EventLogHarness;
  let options: TokenOptions;

  beforeAll(async () => {
    harness = await createEventLogHarness('factory_t1_rv3_token');
    options = { connectionString: harness.pg.superuserUrl, mode: 'assume', actor: 'operator' };
  }, 120_000);

  afterAll(async () => {
    await harness?.destroy();
  });

  it('mints a token, prints it once, and stores only its hash', async () => {
    const result = await runTokenCommand('create', { login: 'alice', scopes: 'inspect,approve', 'ttl-days': '7' }, [], options);
    expect(result.exitCode).toBe(0);
    const token = result.lines.map((line) => line.trim()).find((line) => line.startsWith('fac_'));
    expect(token).toMatch(/^fac_[A-Za-z0-9_-]{43}$/);
    const id = /token (tok_[0-9a-f]{16})/.exec(result.lines[0] ?? '')?.[1];

    const row = await harness.db.selectFrom('cli_tokens').selectAll().where('id', '=', id ?? '').executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(`sha256:${createHash('sha256').update(token ?? '').digest('hex')}`);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row).toMatchObject({ login: 'alice', scopes: ['inspect', 'approve'], created_by: 'operator', revoked_at: null });
    const days = (new Date(String(row.expires_at)).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
  });

  it('refuses an unknown scope, a missing login and an unbounded lifetime', async () => {
    expect((await runTokenCommand('create', { login: 'alice', scopes: 'inspect,root' }, [], options)).exitCode).toBe(2);
    expect((await runTokenCommand('create', {}, [], options)).exitCode).toBe(2);
    expect((await runTokenCommand('create', { login: 'alice', 'ttl-days': '366' }, [], options)).exitCode).toBe(2);
    expect((await runTokenCommand('create', { login: 'alice', 'ttl-days': '0' }, [], options)).exitCode).toBe(2);
  });

  it('revokes a live token once, and says so when there is nothing to revoke', async () => {
    const minted = await runTokenCommand('create', { login: 'bob' }, [], options);
    const id = /token (tok_[0-9a-f]{16})/.exec(minted.lines[0] ?? '')?.[1] ?? '';
    expect((await runTokenCommand('revoke', {}, [id], options)).exitCode).toBe(0);
    const again = await runTokenCommand('revoke', {}, [id], options);
    expect(again.exitCode).toBe(1);
    expect(again.lines.join('\n')).toContain('already revoked');
    expect((await runTokenCommand('revoke', {}, ['tok_unknown'], options)).exitCode).toBe(1);
  });
});

describe('factory intent create, before any network', () => {
  const offline = { fetch: () => Promise.reject(new Error('must not be called')) };

  it('refuses an intent without a repo, or without an issue or a title and body', async () => {
    expect((await runIntentCommand('create', { title: 't', body: 'b' }, offline)).exitCode).toBe(2);
    expect((await runIntentCommand('create', { repo: 'o/r', title: 't' }, offline)).exitCode).toBe(2);
    expect((await runIntentCommand('list', { repo: 'o/r', issue: '#1' }, offline)).exitCode).toBe(2);
  });

  it('refuses a budget that is not whole micro-USD', async () => {
    const result = await runIntentCommand('create', { repo: 'o/r', issue: '#1', 'budget-usd-micros': '1.5' }, offline);
    expect(result.exitCode).toBe(2);
  });
});
