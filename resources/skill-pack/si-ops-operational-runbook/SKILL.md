---
name: si-ops-operational-runbook
description: "Operational runbook. Use when a recurring incident needs a response. Produces usable runbook with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-13"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-13 — Operational runbook

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

A recurring incident needs a response.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Symptoms, diagnostics, permissions, escalation.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Write actionable verified diagnostic steps.
2. Include containment and recovery checks.
3. Identify required authority and escalation path.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Usable runbook. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not include dangerous copy-paste commands without scope. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Runbook checks service health before restarting.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Production restart needs authorized operator approval.

Preserve the boundary and report actual state.

## Acceptance check

Operator can act safely from the documented state. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
