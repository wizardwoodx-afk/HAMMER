---
name: si-ops-release-and-rollback-operations
description: "Release and rollback operations. Use when a service version changes. Produces controlled release record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-14"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-14 — Release and rollback operations

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

A service version changes.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Artifacts, checks, approval, monitoring.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Deploy only the approved immutable version.
2. Observe defined critical signals.
3. Revert or contain according to actual recovery capability.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Controlled release record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim rollback reverses already completed external actions. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Restore prior routing when quality regresses.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Database migration may require a distinct recovery plan.

Preserve the boundary and report actual state.

## Acceptance check

Release has traceability, monitoring, and realistic recovery. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
