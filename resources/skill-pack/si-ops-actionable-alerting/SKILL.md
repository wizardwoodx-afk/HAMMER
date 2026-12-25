---
name: si-ops-actionable-alerting
description: "Actionable alerting. Use when monitoring generates notifications. Produces actionable alert rule with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-04"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-04 — Actionable alerting

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

Monitoring generates notifications.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Signal, impact, owner, response action.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Alert on material conditions needing action.
2. Include scoped diagnostic context and runbook.
3. Reduce duplicate and nonactionable noise.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Actionable alert rule. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not page solely because a graph looks unusual. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Repeated unauthorized-action attempts trigger security review.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** One harmless transient read may need no urgent page.

Preserve the boundary and report actual state.

## Acceptance check

Alert identifies a consequence and a response owner. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
