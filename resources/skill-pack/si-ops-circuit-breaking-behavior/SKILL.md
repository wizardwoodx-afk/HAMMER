---
name: si-ops-circuit-breaking-behavior
description: "Circuit-breaking behavior. Use when a dependency keeps failing. Produces dependency-failure containment with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-08"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-08 — Circuit-breaking behavior

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

A dependency keeps failing.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Failure pattern, recovery probe, fallback.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Stop wasteful repeated calls at defined conditions.
2. Provide a truthful degraded path.
3. Recheck recovery through controlled probes.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Dependency-failure containment. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not pretend fallback data is live. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Cached status is labelled with its age.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Critical fresh data unavailable: withhold the claim.

Preserve the boundary and report actual state.

## Acceptance check

Failure is bounded without misleading the user. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
