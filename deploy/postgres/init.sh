#!/bin/sh
# First-boot setup for the factory's database (run once by the postgres
# image, from /docker-entrypoint-initdb.d, as the bootstrap superuser).
#
# The six runtime roles carry the grants and can never log in. Each process
# logs in as its own user, which is a member of exactly the roles it needs,
# with INHERIT FALSE: a session has no factory privilege at all until it
# runs SET ROLE (the processes do, in FACTORY_DB_ROLE_MODE=assume). So a
# leaked API password cannot write projections, and a leaked worker password
# cannot apply a definition.
set -eu

: "${FACTORY_MIGRATOR_PASSWORD:?FACTORY_MIGRATOR_PASSWORD must be set}"
: "${FACTORY_API_DB_PASSWORD:?FACTORY_API_DB_PASSWORD must be set}"
: "${FACTORY_WORKER_DB_PASSWORD:?FACTORY_WORKER_DB_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrator_password="$FACTORY_MIGRATOR_PASSWORD" \
  -v api_password="$FACTORY_API_DB_PASSWORD" \
  -v worker_password="$FACTORY_WORKER_DB_PASSWORD" <<'SQL'
CREATE ROLE factory_owner     NOLOGIN;
CREATE ROLE factory_app       NOLOGIN;
CREATE ROLE factory_projector NOLOGIN;
CREATE ROLE factory_applier   NOLOGIN;
CREATE ROLE factory_edge      NOLOGIN;
CREATE ROLE factory_readonly  NOLOGIN;

-- Runs migrations and `factory token`; owns the schema.
CREATE ROLE factory_migrator LOGIN NOINHERIT PASSWORD :'migrator_password';
GRANT factory_owner TO factory_migrator WITH INHERIT FALSE, SET TRUE;

CREATE ROLE factory_api LOGIN NOINHERIT PASSWORD :'api_password';
GRANT factory_app TO factory_api WITH INHERIT FALSE, SET TRUE;

CREATE ROLE factory_worker LOGIN NOINHERIT PASSWORD :'worker_password';
GRANT factory_app, factory_projector TO factory_worker WITH INHERIT FALSE, SET TRUE;

CREATE DATABASE factory OWNER factory_owner;
REVOKE ALL ON DATABASE factory FROM PUBLIC;
GRANT CONNECT ON DATABASE factory TO factory_migrator, factory_api, factory_worker;
SQL
