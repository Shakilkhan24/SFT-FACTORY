# ADR-0028: Build the vertical slice first, on nine packages with enforced layers

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decision owners:** the factory owner
- **Supersedes:** the build order of `docs/blueprint/05_TICKET_BACKLOG.md` (bottom-up by component)

---

## Context

After Phase 0 the repository held 26 workspace packages. Ten were empty
scaffolds, and none of the code had carried a real issue to a real pull
request. Seventeen components had been built bottom-up before the first end
to end run, and that run (G1, `H.hello`) used a fake model provider and an
in-memory artefact store. The structure reflected the ticket backlog rather
than the system's actual seams. Tests leaned on fakes that every package
exported from its main barrel, and the dependency rules checked purity and
app isolation but no layering and no cycles.

## Decision

1. **Vertical slice first.** The next milestone is one real issue turned into
   one real PR through real GitHub, a real model, a real container sandbox and
   real Postgres (revival plan RV-3 to RV-6). New components are built only
   when that path needs them.
2. **Nine packages along real seams** (from fourteen with code):

   | Layer | Package | Holds |
   |---|---|---|
   | 0 | `contracts` | Zod schemas, ids, hashing, canonical JSON, Result (was contracts + core) |
   | 1 | `domain` | state machines and the policy engine; pure (was state + policy) |
   | 1 | `store` | Postgres client, migrations runner, event log, projections (was db + eventlog + projections) |
   | 1 | `sandbox` | T1 isolation now, T2 containers in RV-5 (was isolation) |
   | 2 | `gateway`, `definition`, `broker` | model gateway; definition store; tool and credential broker (broker absorbed credentials) |
   | 3 | `artefacts` | run artefacts and redaction |
   | 4 | `orchestrator` | scheduler, runtime, workflows |
   | apps | `api`, `cli`, `dashboard` | processes and UI |

   Empty scaffolds are deleted, not kept as placeholders. A package is created
   by the checklist that gives it real code.
3. **Layers are enforced** by `.dependency-cruiser.json`: each package may
   import only the layers listed for it, there are no import cycles, and no
   package deep-imports another's internals. Each rule has a negative test
   (`tests/unit/deps-rule-negative.test.ts`) proving it fires.
4. **Test doubles live behind `testing` entrypoints** (`@factory/<pkg>/testing`).
   Main barrels export no fakes, and production code may not import a testing
   entrypoint or any `fakes/` path. Fakes stay beside the code they fake.
5. **Mutation testing guards the trust-bearing code.** Stryker runs per scope
   (`domain`, `eventlog`, `broker`) with a break threshold of 80%.

## Consequences

- Imports changed across the repository; `git log --follow` still traces
  files to their original package.
- The gateway's production factory no longer has a `fake` adapter kind, so a
  routing policy cannot point a deployed factory at a fake model.
- The agent work protocol of the original build (phase checklists, context
  bundles, per-ticket worktrees, escalation files) is retired to
  `docs/history/`. The CI guards (oracle-guard, scope-guard) stay.
