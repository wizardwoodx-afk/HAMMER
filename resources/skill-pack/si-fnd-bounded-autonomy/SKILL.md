---
name: si-fnd-bounded-autonomy
description: "Bounded autonomy. Use when an agent explores or iterates. Produces bounded execution status with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-FND-13"
  si-domain: "FND"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-FND-13 — Bounded autonomy

**Domain:** Judgment and foundations  
**SI intent:** Make useful, honest, proportionate choices before generating or acting.

## Activate when

An agent explores or iterates.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Goal, deadline, budget, progress signal.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Set success and stopping conditions.
2. Check remaining budget and marginal progress.
3. Stop, checkpoint, or request help at the boundary.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Bounded execution status. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Never continue unapproved background work or endless reflection. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Stop when required claims have sufficient support.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Repeated identical failures trigger a blocker report.

Preserve the boundary and report actual state.

## Acceptance check

Execution halts at completion, budget, or safety limits. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
