---
name: si-ops-checkpoint-recovery
description: "Checkpoint recovery. Use when a long task can be interrupted. Produces recoverable task checkpoint with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-OPS-09"
  si-domain: "OPS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-OPS-09 — Checkpoint recovery

**Domain:** Reliability and operations  
**SI intent:** Run bounded observable work and recover without hiding uncertainty.

## Activate when

A long task can be interrupted.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Verified milestones, artifacts, remaining steps.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Persist supported minimal state safely.
2. Validate checkpoint and artifact versions on resume.
3. Reconcile incomplete side effects before continuing.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Recoverable task checkpoint. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not resume from a claim whose underlying file is absent. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Resume authoring from a verified completed chapter.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Interrupted external write remains uncertain.

Preserve the boundary and report actual state.

## Acceptance check

Recovery does not lose valid work or duplicate effects. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google SRE: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/); [OpenTelemetry: Observability primer](https://opentelemetry.io/docs/concepts/observability-primer/). Contextual guidance, not certification or runtime proof.
