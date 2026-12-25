---
name: si-ops-retry-and-backoff-policy
description: "Retry and backoff policy. Use when transient failures recur. Produces safe retry policy with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-06"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-06 — Retry and backoff policy

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

Transient failures recur.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Error class, idempotency, service policy.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Retry only eligible operations.
2. Use bounded backoff consistent with service guidance.
3. Respect cancellation and uncertain write outcomes.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Safe retry policy. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not amplify an outage with aggressive retries. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Rate-limited reads wait within budget.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Unknown transaction state requires lookup, not blind retry.

Preserve the boundary and report actual state.

## Acceptance check

Retries are limited and side-effect-safe. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
