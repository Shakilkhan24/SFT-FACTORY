// Postgres-backed stores for the API's own state: browser sessions, CLI
// tokens, idempotency records and the kill switch. Each reads through the
// unit of work, so inside a mutating request it shares that transaction.
import { sql } from '@factory/store';

import type { IdempotencyKey, IdempotencyStore, IdempotentRecord } from '../idempotency.js';
import type {
  AccessPointScope,
  AllowList,
  BrowserSession,
  CliToken,
  KillSwitch,
  SessionStore,
  TokenStore,
} from '../ports.js';
import { isAccessPointScope } from '../ports.js';

import type { UnitOfWork } from './unit-of-work.js';

const iso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

export class PostgresSessionStore implements SessionStore {
  readonly #uow: UnitOfWork;
  readonly #newId: () => string;

  public constructor(uow: UnitOfWork, newId: () => string) {
    this.#uow = uow;
    this.#newId = newId;
  }

  public async bySessionId(sessionId: string): Promise<BrowserSession | undefined> {
    const row = await this.#uow
      .executor()
      .selectFrom('api_sessions')
      .select(['id', 'login', 'csrf_token', 'expires_at'])
      .where('id', '=', sessionId)
      .executeTakeFirst();
    return row === undefined
      ? undefined
      : { id: row.id, login: row.login, csrfToken: row.csrf_token, expiresAt: iso(row.expires_at) };
  }

  public async create(login: string, csrfToken: string, expiresAt: string): Promise<BrowserSession> {
    const id = this.#newId();
    await this.#uow
      .executor()
      .insertInto('api_sessions')
      .values({ id, login, csrf_token: csrfToken, expires_at: expiresAt })
      .execute();
    return { id, login, csrfToken, expiresAt };
  }

  public async destroy(sessionId: string): Promise<void> {
    await this.#uow.executor().deleteFrom('api_sessions').where('id', '=', sessionId).execute();
  }
}

export class PostgresTokenStore implements TokenStore {
  readonly #uow: UnitOfWork;

  public constructor(uow: UnitOfWork) {
    this.#uow = uow;
  }

  public async byHash(tokenHash: `sha256:${string}`): Promise<CliToken | undefined> {
    const row = await this.#uow
      .executor()
      .selectFrom('cli_tokens')
      .select(['id', 'token_hash', 'login', 'scopes', 'expires_at', 'revoked_at'])
      .where('token_hash', '=', tokenHash)
      .executeTakeFirst();
    if (row === undefined) {
      return undefined;
    }
    // A scope the API does not know is dropped rather than trusted: the
    // token then simply cannot reach that access point.
    const scopes = row.scopes.filter((scope): scope is AccessPointScope => isAccessPointScope(scope));
    return {
      id: row.id,
      tokenHash: row.token_hash as `sha256:${string}`,
      login: row.login,
      scopes,
      expiresAt: iso(row.expires_at),
      ...(row.revoked_at === null ? {} : { revokedAt: iso(row.revoked_at) }),
    };
  }
}

export class PostgresIdempotencyStore implements IdempotencyStore {
  readonly #uow: UnitOfWork;

  public constructor(uow: UnitOfWork) {
    this.#uow = uow;
  }

  public async get(
    k: IdempotencyKey,
  ): Promise<
    | { readonly found: true; readonly record: IdempotentRecord; readonly sameRoute: boolean }
    | { readonly found: false }
  > {
    const row = await this.#uow
      .executor()
      .selectFrom('api_idempotency')
      .select(['method', 'path', 'status', 'body', 'request_id'])
      .where('login', '=', k.login)
      .where('key', '=', k.key)
      .executeTakeFirst();
    if (row === undefined) {
      return { found: false };
    }
    return {
      found: true,
      record: { status: row.status, body: row.body, requestId: row.request_id },
      sameRoute: row.method === k.method && row.path === k.path,
    };
  }

  public async put(k: IdempotencyKey, record: IdempotentRecord): Promise<void> {
    await this.#uow
      .executor()
      .insertInto('api_idempotency')
      .values({
        login: k.login,
        key: k.key,
        method: k.method,
        path: k.path,
        status: record.status,
        body: JSON.stringify(record.body ?? null),
        request_id: record.requestId,
      })
      .execute();
  }
}

export class PostgresKillSwitch implements KillSwitch {
  readonly #uow: UnitOfWork;

  public constructor(uow: UnitOfWork) {
    this.#uow = uow;
  }

  public async isEngaged(): Promise<boolean> {
    const row = await this.#uow
      .executor()
      .selectFrom('kill_switch')
      .select('engaged')
      .where('id', '=', 1)
      .executeTakeFirst();
    // No row means the schema is broken; an unknown switch is treated as
    // engaged, so nothing new starts on a factory that cannot tell.
    return row?.engaged ?? true;
  }

  public async set(engaged: boolean, reason: string): Promise<void> {
    await this.#uow
      .executor()
      .updateTable('kill_switch')
      .set({
        engaged,
        reason,
        engaged_at: engaged ? sql<Date>`now()` : null,
      })
      .where('id', '=', 1)
      .execute();
  }
}

/** The owner allow-list comes from configuration, not the database. */
export class ConfiguredAllowList implements AllowList {
  readonly #logins: ReadonlySet<string>;

  public constructor(logins: readonly string[]) {
    this.#logins = new Set(logins.map((login) => login.toLowerCase()));
  }

  public isAllowed(login: string): Promise<boolean> {
    return Promise.resolve(this.#logins.has(login.toLowerCase()));
  }
}
