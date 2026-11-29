#!/usr/bin/env bash
# run-pack-ddl-oracle.sh — run the PACK's own DDL oracle, unmodified.
#
# The pack's `reference/validate_ddl.sh` is the seed oracle for the schema and
# is read-only. It needs a local `psql` and a superuser; this wrapper points
# it at whatever cluster FACTORY_TEST_PG_URL names (compose, CI service
# container, or a native install) using libpq environment variables.
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/.." && pwd)"
PACK_ROOT="$REPO_ROOT/software-factory-pack/software-factory-pack"

URL="${FACTORY_TEST_PG_URL:-postgresql://factory:factory@127.0.0.1:5432/factory}"
DB="${DB:-factory_ddl_test}"

# Split the URL into libpq variables so `psql -U <user>` in the pack script
# reaches the right host with the right password.
eval "$(node -e '
  const u = new URL(process.argv[1]);
  const q = (v) => `'"'"'${String(v).replace(/'"'"'/g, `'"'"'\\'"'"''"'"'`)}'"'"'`;
  console.log(`export PGHOST=${q(u.hostname)} PGPORT=${q(u.port || 5432)}`);
  console.log(`export PGPASSWORD=${q(decodeURIComponent(u.password))}`);
  console.log(`export PGDATABASE=${q(u.pathname.slice(1) || "postgres")}`);
  console.log(`SUPERUSER=${q(decodeURIComponent(u.username))}`);
' "$URL")"

if ! psql -U "$SUPERUSER" -tAqc 'SELECT 1' >/dev/null 2>&1; then
  echo "run-pack-ddl-oracle: no Postgres at $PGHOST:$PGPORT as $SUPERUSER." >&2
  echo "  start one with: docker compose -f docker-compose.dev.yml up -d postgres" >&2
  exit 2
fi

# The pack script wraps `-c` statements in literal double quotes because its
# default path re-parses them through `su postgres -c`. Calling psql directly,
# those quotes would reach the server, so a shim strips them (and the escaped
# dollar-quotes) before exec'ing the real psql.
REAL_PSQL="$(command -v psql)"
SHIM_DIR="$(mktemp -d)"
trap 'rm -rf "$SHIM_DIR"' EXIT
cat > "$SHIM_DIR/psql" <<'SHIM'
#!/usr/bin/env bash
args=()
while [ $# -gt 0 ]; do
  if [ "$1" = "-c" ]; then
    stmt="$2"
    if [[ "$stmt" == \"*\" ]]; then stmt="${stmt:1:${#stmt}-2}"; fi
    stmt="${stmt//\\\$/\$}"
    args+=("-c" "$stmt"); shift 2
  else
    args+=("$1"); shift
  fi
done
exec __REAL_PSQL__ "${args[@]}"
SHIM
sed -i "s|__REAL_PSQL__|$REAL_PSQL|" "$SHIM_DIR/psql"
chmod +x "$SHIM_DIR/psql"

PATH="$SHIM_DIR:$PATH" PGSUPER="psql -U $SUPERUSER" DB="$DB" bash "$PACK_ROOT/reference/validate_ddl.sh"
