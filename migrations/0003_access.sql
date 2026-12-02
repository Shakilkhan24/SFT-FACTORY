-- 0003_access.sql: what the access-point API needs to run on Postgres
-- instead of in-memory stores (revival plan RV-3).
--
-- * api_sessions     browser sessions (the dashboard's cookie)
-- * cli_tokens       `fac_…` CLI tokens, stored only as their sha256
-- * api_idempotency  Idempotency-Key results, so a retried POST is a replay
--                    and not a second action, across restarts and processes
--
-- Forward-only: never edit this file once applied; change it with a 0004.
-- Every table gets its GRANTs here; default privileges are not used.

CREATE SCHEMA IF NOT EXISTS factory; SET search_path TO factory, public;

CREATE TABLE api_sessions (
  id          text        PRIMARY KEY,
  login       text        NOT NULL,
  csrf_token  text        NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_sessions_expires_idx ON api_sessions (expires_at);

CREATE TABLE cli_tokens (
  id          text        PRIMARY KEY,
  token_hash  text        NOT NULL UNIQUE CHECK (token_hash ~ '^sha256:[0-9a-f]{64}$'),
  login       text        NOT NULL,
  scopes      text[]      NOT NULL CHECK (cardinality(scopes) > 0),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_by  text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_idempotency (
  login       text        NOT NULL,
  key         text        NOT NULL,
  method      text        NOT NULL,
  path        text        NOT NULL,
  status      integer     NOT NULL,
  body        jsonb       NOT NULL,
  request_id  text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (login, key)
);
CREATE INDEX api_idempotency_created_idx ON api_idempotency (created_at);

-- The API runs as factory_app. Sessions are created and destroyed by it;
-- tokens are minted by the owner (`factory token create`) and only read by
-- the API; idempotency records are written once and never updated.
GRANT SELECT, INSERT, DELETE ON api_sessions    TO factory_app;
GRANT SELECT                 ON cli_tokens      TO factory_app;
GRANT SELECT, INSERT         ON api_idempotency TO factory_app;

-- The API serves the task views from the projection and reports the
-- projector's lag, so it reads both (it never writes them).
GRANT SELECT ON task_current, projection_cursors TO factory_app;

GRANT SELECT ON api_sessions, cli_tokens, api_idempotency TO factory_readonly;
