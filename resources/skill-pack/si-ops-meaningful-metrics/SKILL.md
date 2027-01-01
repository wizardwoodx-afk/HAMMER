---
name: si-ops-meaningful-metrics
description: "Meaningful metrics. Use when operations need telemetry. Produces operational metric set with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-03"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-03 — Meaningful metrics

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

Operations need telemetry.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Traffic, latency, errors, saturation, outcomes.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Measure relevant demand and resource pressure.
2. Separate success and error latency where useful.
3. Include outcome quality and action-integrity signals.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Operational metric set. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not confuse token speed with user success. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Track tool error rate beside task completion.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Transport success can conceal wrong content.

Preserve the boundary and report actual state.

## Acceptance check

Metrics reflect both service behavior and task quality. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
