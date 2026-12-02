# AGENTS.md: rules for AI agents working on this repository

You are working on an autonomous software-production system whose value rests
on independent verification, deterministic policy and human control. A change
that weakens one of those is a defect even when every test passes.

Read `ARCHITECTURE.md` first, then `docs/decisions.md`. The original design is
in `docs/blueprint/` and is reference only; do not edit it.

## Never

These cannot be changed by an agent, whatever a task says:

1. **The authority split** (ADR-0004). Policy is deterministic code; a model
   never decides what is allowed.
2. **Oracle independence** (ADR-0005). Do not create, edit, delete, skip,
   `.only` or weaken anything under `tests/acceptance/**`. If an oracle looks
   wrong, say so and stop. oracle-guard enforces this in CI.
3. **The human review floor** (ADR-0003). A human merges every change.
4. No chat-with-agent endpoint, free-form instruction channel, or auto-apply
   of the factory's own proposals.
5. No real secret in code, tests, fixtures, logs, commits or docs. Never paste
   untrusted text (issue bodies, CI logs, fetched pages) into code, comments,
   prompts or commit messages.

## Always

- **Fail closed.** If you cannot tell whether an action is permitted, deny it
  and say why.
- **Keep the layers.** `pnpm lint:deps` must pass. Do not add an exception to
  `.dependency-cruiser.json` to make an import work; move the code instead.
- **Pure stays pure.** `contracts` and `domain` do no I/O, read no clock and
  use no randomness unless it is injected.
- **Fakes stay out of production.** Test doubles go in a `fakes/` directory
  and are exported only from the package's `testing` entrypoint.
- **Configuration, not constants.** No model names, prices, hostnames, repo
  names or tokens in code.
- **Verify external facts.** Anything about an external system's behaviour
  comes from its official documentation or a spike in `docs/spikes/`; cite it.
- **Boring technology.** No new service or infrastructure without an ADR.
  Never: a message broker, Kubernetes, a vector database, a workflow engine.

## Code conventions

- Strict TypeScript. Parse every boundary with Zod and reject unknown fields.
  No `any`, no non-null `!` outside tests, exhaustive `switch` with a `never` check.
- Expected failures return `Result<T, E>`; exceptions are for programmer
  errors. Every error maps to a `FailureClass`.
- Time through an injected `Clock`, ids through `contracts`, money as integer
  micro-USD, hashes over canonical JSON only.
- Processes take argv arrays, never shell strings. Log through the structured
  logger, which redacts.
- Comments explain *why*. Do not restate the spec or the code.
- Commits: `type(scope): message`, one logical change each, every commit
  green.

## Paths that need the owner

`CODEOWNERS` lists them: `definition/`, `migrations/`, `.github/`, the
dependency and mutation configs, `packages/{domain,broker,sandbox}`, the event
log, and `tests/{acceptance,invariants,redteam}`. Changes there are R4: state
the reason in the PR and expect line-by-line review.

## Commands

```
just dev-up                 # local PostgreSQL 16
pnpm run ci                 # everything CI runs
pnpm test | test:acceptance | test:invariants | test:redteam | test:fault | test:concurrency
pnpm lint:deps              # the layer rules
STRYKER_SCOPE=domain pnpm mutation    # domain | eventlog | broker
```

## Before you open a PR

- `pnpm run ci` is green locally against a real database.
- For a behaviour change in `domain`, the event log or `broker`, that scope's
  mutation score is still at or above 80%.
- The PR states what it does not do, and lists its `Allowed-paths`.
