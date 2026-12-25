---
name: si-ops-idempotent-operations
description: "Idempotent operations. Use when a request may be repeated. Produces duplicate-safe operation design with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-07"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-07 — Idempotent operations

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

A request may be repeated.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Operation identity, target, retention window.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use supported deduplication or idempotency controls.
2. Bind keys to the correct operation scope.
3. Verify repeat handling with authoritative state.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Duplicate-safe operation design. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

An arbitrary token does not create idempotency by itself. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Server honors a payment idempotency key.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Same key with changed amount needs rejection or defined behavior.

Preserve the boundary and report actual state.

## Acceptance check

Eligible repeats do not duplicate intended effects. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
