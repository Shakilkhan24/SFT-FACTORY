# ADR-0029: One edge proxy for sandbox egress and model passthrough

- **Status:** Accepted (implemented in revival plan RV-5)
- **Date:** 2026-12-02
- **Decision owners:** the factory owner
- **Supersedes:** the two-container edge in `docs/blueprint/02_ARCHITECTURE_SPEC.md` (a registry egress proxy plus a separate gateway passthrough)

---

## Context

A T2 sandbox runs untrusted code and an untrusted coding agent. It needs two
kinds of outbound traffic: package registries (allow-listed per repository)
and the model provider, through the gateway so that every call is budgeted
and recorded. The blueprint gives each its own edge container. For a single
owner on one host that means two hardened network surfaces, two sets of
credentials and two places where an allow-list can drift.

## Decision

A single edge proxy is the sandbox network's only route out.

- Every request carries a per-task token, minted when the sandbox starts and
  revoked when it stops. A request without a live token is refused.
- Registry traffic is checked against the repository's allow-list.
- Model traffic is forwarded to the gateway, which applies routing, budget
  and recording exactly as for any other call. The sandbox never sees a
  provider key.
- Every request and refusal is written to the edge outbox and appears in the
  run's event history.

## Consequences

- One surface to harden and red-team (RV-8 adds egress attacks against it).
- The proxy holds the gateway's address but no provider credentials.
- If the proxy is down, sandboxes cannot reach anything. That fails closed,
  which is the intended direction.
