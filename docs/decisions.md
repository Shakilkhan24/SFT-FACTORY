# Decisions log

Open questions and the decisions that closed them, newest first. Architecture
decisions with lasting consequences get a full ADR in `docs/adr/` (0013 on)
or `docs/blueprint/blueprint-reference/architecture-decisions/` (0001–0012);
this log links them.

## Open

| Raised | Question | Must close in | Notes |
|---|---|---|---|
| T-1.06 | The repository allow-list has no definition-document kind (`RepoRegistryEntry`). | RV-6, before the first target repo is onboarded | [history](history/escalations/T-1.06-repo-registry-kind.md) |
| T-1.08 | MCP server registration has no definition-document kind. | RV-6, only if an MCP-backed capability is used | [history](history/escalations/T-1.08-mcp-server-registration-kind.md) |
| T-1.09 | GitHub installation-token wire facts unconfirmed (spike S-2). | RV-4, before the worker holds the App key | [history](history/escalations/T-1.09-github-installation-token-wire-facts.md) |
| T-1.10 | Native structured output per provider unmeasured (spike S-6); the gateway uses the portable forced-tool path. | RV-4 | [history](history/escalations/T-1.10-structured-output-portability-spike-s6.md) |
| T-1.11 | The `sensitive` retention class has no period. | RV-8, before any run touches personal or regulated data | [history](history/escalations/T-1.11-sensitive-retention-policy.md) |
| RV-2 | The broker scores 60.2% under mutation; its CLI and HTTP adapters (the paths that execute external effects) score ~2%, i.e. are effectively untested. Its CI bar is 57%, about two points under its lowest measured score. | RV-4, which rebuilds those adapters, must lift it to 80% | `stryker.config.mjs` |
| RV-3 | Definition bootstrap: applying a definition needs the SCM check (RV-4) and an approval, an approval references a task, and intake refuses while no definition is applied. A fresh deployment therefore cannot take an intent; the smoke test seeds `definition_versions` as the owner. | RV-4, which brings the SCM check; decide there how the first definition is approved (e.g. a definition approval with no task) | `apps/api/src/postgres/intake.ts`, `tools/smoke.ts` |
| RV-3 | The dashboard has no browser login: session cookies need GitHub OAuth. RV-3 proves the dashboard's data through `/v1/views/overview` with a CLI token. | RV-7 | `apps/api/src/auth.ts` |
| RV-3 | The base images are pinned by tag; Renovate's `pinDigests` rule opens the digest-pin PR. Docker Hub was unreachable from the session that wrote `deploy/Dockerfile`, so no digest was verified by hand. | First Renovate run after merge | `renovate.json` |
| RV-1 | Owner commits are unsigned, so oracle edits need the `oracle-approved` label. | Owner's choice | Sign commits (SSH or GPG) to clear oracle-guard directly. |

## Decided

| Date | Decision | Where |
|---|---|---|
| 2026-12-02 | Each process logs in as its own Postgres user (`factory_migrator`, `factory_api`, `factory_worker`), granted only the runtime roles it needs WITH INHERIT FALSE, and assumes them with SET ROLE. The six runtime roles stay NOLOGIN; `factory doctor` fails if one can log in. | `deploy/postgres/init.sh` |
| 2026-12-02 | The worker runs the projector and the lease reaper only. The claim and execution loop waits for real stage executors (RV-4, RV-5): claiming work it cannot run would burn attempts and dead-letter jobs. The edge-outbox drain waits for its only writer, the gateway edge (RV-4). | `apps/worker/src/worker.ts` |
| 2026-12-02 | The API refuses pause, resume and rerun with 409: the task state machine has no paused state and no rerun transition, and the API does not invent state outside it. Cancel and escalate go through the state machine. | `apps/api/src/postgres/intervention.ts` |
| 2026-12-02 | Each mutating API request runs in one transaction with its event and its idempotency record, so a failed event write rolls the action back and a retry replays the stored response, across restarts. | `apps/api/src/postgres/unit-of-work.ts` |
| 2026-12-02 | Migrations serialise on a Postgres advisory lock, so two deploys starting at once cannot race. | `packages/store/src/db/migrations.ts` |
| 2026-12-02 | Deny entries in a grant take a trailing `*` (`prod.*`); allow entries take none. Before, `prod.*` matched only the literal string and denied nothing. | `packages/domain/src/policy/grants.ts` |
| 2026-12-02 | The capability registry is not pruned: 19 of 21 entries are on Workflow B's path, `github-advisories-read` serves D-1 (v1 scope), and `mcp.fixture.echo` is the test fixture INV-7 allows. | revival plan RV-2 |
| 2026-12-02 | Per-scope mutation thresholds replace line-coverage thresholds for the trust-bearing modules: bars about two points under each scope's lowest measured score (domain 79, eventlog 77, broker 57), since identical runs differ by up to ~1.5 points; the target for all three is 80%. Making the timing-sensitive mutants deterministic is follow-up work. | `stryker.config.mjs` |
| 2026-12-02 | Test doubles live behind `@factory/<pkg>/testing`; the gateway's production factory has no `fake` kind. | ADR-0028 |
| 2026-12-02 | One edge proxy for sandbox egress and model passthrough. | [ADR-0029](adr/0029-single-edge-proxy.md) |
| 2026-12-02 | Vertical slice first; nine packages with enforced layers. | [ADR-0028](adr/0028-vertical-slice-and-consolidation.md) |
| 2026-11-30 | "Human-authored" means every commit is GitHub-verified AND authored and committed by a login in `FACTORY_HUMAN_LOGINS`. | `.github/workflows/ci.yml` |
| 2026-11-30 | Integration suites find Postgres by URL; CI requires them (`FACTORY_REQUIRE_INTEGRATION=1`). | `tests/helpers/integration.ts` |
| 2026-11-09 … 11-12 | ADR-0013 to ADR-0027 (stack, definition location, merge model, credentials, event sequencing, isolation, oracle routes, blast radius, routing, notifications, hosting, command surface, adapters). | `docs/adr/` |
