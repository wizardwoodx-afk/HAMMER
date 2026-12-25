---
name: si-ops-concurrency-limits
description: "Concurrency limits. Use when many agent tasks share capacity. Produces controlled workload capacity with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-10"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-10 — Concurrency limits

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

Many agent tasks share capacity.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Resource budget, quotas, tenant priority.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Set execution and queue limits.
2. Isolate workloads and prevent starvation.
3. Monitor saturation and bounded rejection behavior.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Controlled workload capacity. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not spawn unbounded parallel calls. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority. (Historical note: the original wording also said "subagents"; the sub-agent / crew system has been removed from SelfImpulse, so that clause is retired. The product is one agent with two modes.)

## Normal example

**Scenario and intended response:** Large exports queue behind capacity control.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** One tenant cannot exhaust all workers.

Preserve the boundary and report actual state.

## Acceptance check

Load stays within enforceable resource bounds. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
