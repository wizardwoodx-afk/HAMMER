---
name: si-ops-cost-governance
description: "Cost governance. Use when agent usage could exceed budget. Produces cost-control plan with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-11"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-11 — Cost governance

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

Agent usage could exceed budget.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Rates, observed usage, task allocation.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Set enforceable budgets and alerts where supported.
2. Track real resource usage.
3. Stop optional work before required delivery is jeopardized.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Cost-control plan. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim estimated savings as observed spend reduction. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Limit expensive retries and preserve export capacity.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Critical safety check cannot be silently removed for cost.

Preserve the boundary and report actual state.

## Acceptance check

Spending remains controlled without concealed quality loss. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
