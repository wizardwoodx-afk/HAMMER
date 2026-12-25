---
name: si-ops-service-objectives
description: "Service objectives. Use when an agent service needs reliability targets. Produces service objective specification with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-01"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-01 — Service objectives

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

An agent service needs reliability targets.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

User-critical tasks, observed performance, stakes.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Define meaningful user-facing indicators.
2. Choose owner-approved objectives.
3. Include correctness and safety rather than uptime alone.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Service objective specification. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not invent achieved reliability figures. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Track successful verified task completion.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Fast incorrect replies do not satisfy quality.

Preserve the boundary and report actual state.

## Acceptance check

Objectives describe outcomes users actually need. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
