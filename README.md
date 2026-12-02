# Software Factory

A single-owner, GitHub-native software factory: a reviewed issue goes in and
a verified pull request comes out. The acceptance oracle is fixed before
implementation, every consequential action is policy-checked and recorded
in an append-only hash-chained event log, and **a human merges every change**
(autonomy L2).

- **How it is built:** [`ARCHITECTURE.md`](ARCHITECTURE.md)
- **Open questions and decisions:** [`docs/decisions.md`](docs/decisions.md), ADRs in [`docs/adr/`](docs/adr/)
- **Rules for AI agents working here:** [`AGENTS.md`](AGENTS.md)
- **The original design pack** (read-only reference): `docs/blueprint/`, starting with `01_MISSION_SCOPE_AND_DECISIONS.md`

## Status

| Area | State |
|---|---|
| Spine: contracts, domain (state machines + policy), store (Postgres, event log, projections), definition, broker, gateway, artefacts, T1 sandbox, orchestrator, API, CLI | Built and tested, including against real PostgreSQL 16 in CI; policy, state machines and event log mutation-tested at ≥ 80% |
| Runnable processes (`api`, `worker`, CLI) and a compose deployment | Built (RV-3). An intent created with the CLI reaches the dashboard's overview; nothing executes it yet |
| Real GitHub, model-provider and Docker-sandbox paths | Not yet exercised end to end |
| Workflow B (issue → PR) stages: context, oracle, harness, verify, review, merge | Not yet built |

The revival plan (checklists RV-1 … RV-10) tracks the remaining work.

## Quick start

Requirements: Node (see `.nvmrc`), pnpm 10, Docker (for the dev database) and
a `psql` client.

```bash
pnpm install
just dev-up        # PostgreSQL 16 on 127.0.0.1:5432
just ci            # everything CI runs
```

## Run the factory

```bash
cp deploy/.env.example deploy/.env     # set every value
just factory-up                        # build the image; start postgres, migrate, api, worker
just factory token create --login <your-github-login>
just factory login --token fac_…
just factory doctor
```

The API listens on `127.0.0.1:3001` only. Two limits today, both recorded in
`docs/decisions.md`: the dashboard has no browser login until RV-7, and a
fresh deployment refuses intents until a definition is applied, which needs
the SCM check from RV-4.

## Test environment policy

Integration suites find PostgreSQL through `FACTORY_TEST_PG_URL` (default
`postgresql://factory:factory@127.0.0.1:5432/factory`, any superuser URL
works).

- **Locally**, a missing dependency skips those suites and prints why.
- **In CI**, `FACTORY_REQUIRE_INTEGRATION=1` turns a missing dependency into
  a failure, so a green run means the database-backed code really ran.
- The Docker data-plane half of INV-1 is opt-in (`FACTORY_DOCKER_TESTS=1`)
  until the T2 sandbox is rebuilt.

| Command | What it runs |
|---|---|
| `pnpm test` | unit |
| `pnpm test:acceptance` / `test:invariants` / `test:redteam` | oracle suites |
| `pnpm test:fault` / `test:concurrency` | crash-resume and lease concurrency |
| `pnpm ddl:oracle` | the pack's own DDL oracle against the real server |
| `STRYKER_SCOPE=domain pnpm mutation` | mutation testing (`domain`, `eventlog`, `broker`) |
