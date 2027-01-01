---
name: si-evl-trigger-precision-testing
description: "Trigger precision testing. Use when a skill may activate too often or too rarely. Produces activation findings with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-04"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-04 — Trigger precision testing

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

A skill may activate too often or too rarely.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Description, positive tasks, near-miss tasks.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Test cases where activation is useful.
2. Test cases where it should stay inactive.
3. Revise routing from observed mistakes.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Activation findings. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not optimize recall alone. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Color audit activates for palette checking.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Simple greeting should not load a design stack.

Preserve the boundary and report actual state.

## Acceptance check

Routing avoids material over- and under-activation. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
