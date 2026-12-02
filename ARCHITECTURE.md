# Architecture

How the factory is built today. The original design is in `docs/blueprint/`
(read-only); where this file and the blueprint disagree, this file describes
the code and an ADR in `docs/adr/` records why.

## The shape

```
                 ┌──────────── apps ────────────┐
                 │  api (Fastify)   cli   dashboard │
                 └───────────────┬───────────────┘
                                 │
  L4                       orchestrator              scheduler · runtime · workflows
                                 │
  L3                         artefacts               run records · object store · redaction
                                 │
  L2            gateway      definition      broker  model calls · definition store · tools + credentials
                    │             │             │
  L1         store ─┴──── domain ─┴──── sandbox     Postgres + event log + projections · state machines + policy (pure) · isolation
                                 │
  L0                         contracts               schemas · ids · hashing · canonical JSON · Result
```

A package imports only from the layers below it. `.dependency-cruiser.json`
enforces this, along with no cycles, no deep imports into another package,
and no production import of test doubles. `pnpm lint:deps` runs it, and each
rule has a test that proves it fires.

## The rules the code is built around

| Rule | Where it lives |
|---|---|
| Policy is deterministic code; models never decide what is allowed. | `domain/src/policy` (pure, no I/O) |
| Every consequential action is an event in an append-only, hash-chained log. | `store/src/eventlog`, `migrations/` |
| State changes only through the transition table and its guards. | `domain/src/state` |
| Agents never hold credentials; the broker mints narrow, short-lived ones per call. | `broker` |
| Every model call goes through the gateway: routed, budgeted, recorded. Only factory-built adapters are callable. | `gateway` |
| The acceptance oracle exists before implementation, and the implementer may not edit it. | oracle-guard in CI; `tests/acceptance/**` |
| A human merges every change (autonomy L2). | merge guard `autonomyPermitsOrHumanInitiated`; CODEOWNERS |
| Behaviour is defined by a versioned definition applied from a merged git SHA. | `definition/`, `packages/definition` |

## Packages

| Package | Responsibility | Notes |
|---|---|---|
| `contracts` | Zod schemas for every boundary, exported as JSON Schema; ids, hashing, canonical JSON, Result/FactoryError | `pnpm schemas:check` keeps `schemas/` in sync |
| `domain` | Task and node state machines with guards; the policy engine (deny rules → equivalent-effect escalation → autonomy → grants → effect class → tier → default deny) | Pure. Mutation score ≥ 80% enforced |
| `store` | Postgres pool and migrations runner; event log (gapless seq, per-aggregate CAS, hash chain); projections and rebuild | Event log mutation-tested |
| `sandbox` | T1 isolation: read-only snapshots, clean worktrees, a process runner with no network | T2 containers come in RV-5 |
| `gateway` | Provider adapters (Anthropic, OpenAI-compatible) behind a factory and a guard; routing, failover, budget, call records | No `fake` kind in production |
| `definition` | Validates and applies the definition bundle from a merged commit | |
| `broker` | Capability registry, policy-checked tool invocation, credential leases and the secret store | Mutation-tested |
| `artefacts` | Run records, the object-store port, redaction before anything is persisted | |
| `orchestrator` | Job queue with leases and heartbeats, the stage runner, reclaimers, the `hello` workflow | Workflow B stages come in RV-6 |
| `apps/api` | Access-point API on Postgres: auth, idempotency, rate limits, SSE stream; one transaction per mutating request | Browser login (OAuth) comes in RV-7 |
| `apps/worker` | The projector and the lease reaper, each under its own role; a health endpoint | Claim/execute loop in RV-4/RV-5 |
| `apps/cli` | `factory doctor`, `db migrate`, `token`, `intent`, `projections rebuild`, `audit`, `definition` | |
| `apps/dashboard` | The operational view | |

## Testing

| Suite | Runs against | Purpose |
|---|---|---|
| `tests/unit` | in-process, with `@factory/*/testing` doubles | behaviour of each module |
| `tests/acceptance` | real Postgres | the oracle per ticket; protected by oracle-guard |
| `tests/invariants` | real Postgres (+ Docker, opt-in) | INV-1 … INV-12 |
| `tests/redteam` | real Postgres | attack cases AT-* |
| `tests/fault`, `tests/concurrency` | real Postgres, real processes | crash/resume, lease races |
| `tests/integration` | real Postgres, the built API and worker | the production composition, process config and shutdown |
| `tools/smoke.ts` (CI job `smoke`) | the built image under compose | an intent from the CLI reaches the dashboard's overview |
| mutation (`pnpm mutation`) | Stryker over unit + acceptance + invariants + red-team | that the tests notice behaviour changes |

CI requires every database-backed suite (`FACTORY_REQUIRE_INTEGRATION=1`).

## What is not built yet

Real GitHub, provider
and object-store paths (RV-4); the T2 container sandbox and edge proxy
(RV-5, ADR-0029); Workflow B's stages (RV-6). See `docs/decisions.md` for
the open questions that gate them.

## Running it

`deploy/` holds the factory's image (`deploy/Dockerfile`) and a compose stack
(`deploy/compose.yaml`): Postgres, a one-shot migration, the API and the
worker. Each process logs in as its own database user and assumes only the
roles it needs. See the README's "Run the factory".
