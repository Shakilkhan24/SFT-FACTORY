// `factory token create | revoke` — mint and revoke CLI tokens.
//
// These run as the owner role, directly against the database: the API can
// read tokens but never write them, so no API caller can mint itself a
// token. The plaintext is printed exactly once; only its sha256 is stored.
import { randomBytes } from 'node:crypto';

import { toSha256Digest } from '@factory/contracts';
import { createDatabase, destroyDatabase, sql } from '@factory/store';

import type { CliResult } from './result.js';

/** The scopes an access-point token can carry (mirrors the API's list). */
export const TOKEN_SCOPES = [
  'define-intent',
  'approve',
  'review',
  'inspect',
  'intervene',
  'amend-factory',
] as const;

const DEFAULT_SCOPES = ['define-intent', 'inspect'] as const;
const DEFAULT_TTL_DAYS = 30;
const MAX_TTL_DAYS = 365;

export interface TokenOptions {
  readonly connectionString: string;
  readonly mode: 'direct' | 'assume';
  /** Who is minting: recorded as `created_by`. */
  readonly actor: string;
}

const usage: CliResult = {
  lines: [
    'usage: factory token create --login <github-login> [--scopes a,b] [--ttl-days N]',
    '       factory token revoke <token-id>',
    '',
    `scopes: ${TOKEN_SCOPES.join(', ')} (default: ${DEFAULT_SCOPES.join(',')})`,
  ],
  exitCode: 2,
};

export const runTokenCommand = async (
  subcommand: string | undefined,
  flags: Readonly<Record<string, string | boolean>>,
  positional: readonly string[],
  options: TokenOptions,
): Promise<CliResult> => {
  if (subcommand === 'create') {
    return createToken(flags, options);
  }
  if (subcommand === 'revoke') {
    return revokeToken(positional[0], options);
  }
  return usage;
};

const createToken = async (
  flags: Readonly<Record<string, string | boolean>>,
  options: TokenOptions,
): Promise<CliResult> => {
  const login = typeof flags['login'] === 'string' ? flags['login'].trim() : '';
  if (login === '') {
    return usage;
  }
  const scopes =
    typeof flags['scopes'] === 'string'
      ? flags['scopes'].split(',').map((scope) => scope.trim()).filter((scope) => scope !== '')
      : [...DEFAULT_SCOPES];
  const unknown = scopes.filter((scope) => !(TOKEN_SCOPES as readonly string[]).includes(scope));
  if (unknown.length > 0 || scopes.length === 0) {
    return { lines: [`unknown scope(s): ${unknown.join(', ') || '(none given)'}`, ...usage.lines], exitCode: 2 };
  }
  const ttlDays = typeof flags['ttl-days'] === 'string' ? Number(flags['ttl-days']) : DEFAULT_TTL_DAYS;
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > MAX_TTL_DAYS) {
    return { lines: [`--ttl-days must be a whole number from 1 to ${String(MAX_TTL_DAYS)}`], exitCode: 2 };
  }

  const token = `fac_${randomBytes(32).toString('base64url')}`;
  const id = `tok_${randomBytes(8).toString('hex')}`;
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);

  const db = createDatabase({
    connectionString: options.connectionString,
    role: 'factory_owner',
    mode: options.mode,
    max: 1,
  });
  try {
    await db
      .insertInto('cli_tokens')
      .values({
        id,
        token_hash: toSha256Digest(token),
        login,
        scopes: [...new Set(scopes)],
        expires_at: expiresAt,
        created_by: options.actor,
      })
      .execute();
  } finally {
    await destroyDatabase(db);
  }

  return {
    lines: [
      `token ${id} for ${login}`,
      `  scopes:  ${[...new Set(scopes)].join(', ')}`,
      `  expires: ${expiresAt.toISOString()}`,
      '',
      'The token is shown once and cannot be recovered. Store it now:',
      '',
      `  ${token}`,
      '',
      'then: factory login --token <token>',
    ],
    exitCode: 0,
  };
};

const revokeToken = async (id: string | undefined, options: TokenOptions): Promise<CliResult> => {
  if (id === undefined || id.trim() === '') {
    return usage;
  }
  const db = createDatabase({
    connectionString: options.connectionString,
    role: 'factory_owner',
    mode: options.mode,
    max: 1,
  });
  try {
    const revoked = await db
      .updateTable('cli_tokens')
      .set({ revoked_at: sql<Date>`now()` })
      .where('id', '=', id)
      .where('revoked_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (revoked === undefined) {
      return { lines: [`no live token "${id}" (unknown, or already revoked)`], exitCode: 1 };
    }
    return { lines: [`revoked ${id}`], exitCode: 0 };
  } finally {
    await destroyDatabase(db);
  }
};
