# <one-line summary>

## Why

<!-- The problem this solves, in two or three sentences. Link the revival-plan
     item or issue. -->

## What changed

<!-- The behaviour that is different now. Not a file list. -->

## What this does NOT do

<!-- Deferred, out of scope, or knowingly incomplete. A PR that hides its gaps
     is worse than one that states them. -->

## Evidence

<!-- Commands run and their result (CI links are fine). For behaviour changes
     to policy, the broker, the event log or the state machines: the mutation
     score for that scope (`STRYKER_SCOPE=<scope> pnpm mutation`). -->

## Risk tier

<!-- R0 | R1 | R2 | R3 | R4. R4 paths (see CODEOWNERS) need the owner's
     review, and edits to tests/acceptance/** need the `oracle-approved` label. -->

## Allowed-paths:

<!-- Parsed by tools/guards/scope-guard in CI: one glob per line, the PR fails
     if it touches a path outside them. -->
- `path/**`
