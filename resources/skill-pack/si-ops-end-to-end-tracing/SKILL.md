---
name: si-ops-end-to-end-tracing
description: "End-to-end tracing. Use when a task crosses components. Produces traceable execution record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-02"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-02 — End-to-end tracing

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

A task crosses components.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Request identity, tool calls, privacy policy.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Correlate stages through scoped identifiers.
2. Record relevant timings and outcomes.
3. Protect sensitive content and restrict access.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Traceable execution record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not log private reasoning or raw secrets unnecessarily. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Link export failure to converter operation.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Cross-tenant trace access needs strict control.

Preserve the boundary and report actual state.

## Acceptance check

Authorized reviewers can diagnose relevant failures. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
