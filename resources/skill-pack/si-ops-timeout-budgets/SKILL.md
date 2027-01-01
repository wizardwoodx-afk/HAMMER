---
name: si-ops-timeout-budgets
description: "Timeout budgets. Use when operations may stall. Produces bounded execution timing with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-05"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-05 — Timeout budgets

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

Operations may stall.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Deadline, stage dependencies, tool limits.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Set stage and end-to-end time limits.
2. Preserve time for cleanup and handoff.
3. Stop or degrade transparently when a limit is reached.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Bounded execution timing. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not let retries exceed the user's approved deadline. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Conversion timeout returns a clear failure state.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Remote job may still run: reconcile before retry.

Preserve the boundary and report actual state.

## Acceptance check

System has a defined timeout outcome. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
