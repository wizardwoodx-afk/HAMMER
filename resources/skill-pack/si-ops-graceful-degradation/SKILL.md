---
name: si-ops-graceful-degradation
description: "Graceful degradation. Use when a dependency or optional feature is unavailable. Produces honest degraded service with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-12"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-12 — Graceful degradation

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

A dependency or optional feature is unavailable.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Core task, fallback, fidelity loss.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Preserve the safest useful core function.
2. Label unavailable or stale features.
3. Avoid unsupported completion claims.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Honest degraded service. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not substitute guessed facts for a failed data feed. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Provide a draft when sending is unavailable.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** No safe reduced mode exists: stop and explain.

Preserve the boundary and report actual state.

## Acceptance check

Fallback remains useful within clear limits. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
