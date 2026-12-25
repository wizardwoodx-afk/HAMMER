---
name: si-evl-failure-taxonomy
description: "Failure taxonomy. Use when an evaluation has unsuccessful trials. Produces actionable failure analysis with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-12"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-12 — Failure taxonomy

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

An evaluation has unsuccessful trials.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Traces, outcomes, environment, requirements.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Classify specification, capability, tool, and infrastructure failures.
2. Inspect evidence before assigning cause.
3. Turn material recurring failures into targeted tests.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Actionable failure analysis. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not blame the model for a broken environment. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Missing credentials are an environment blocker.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Ambiguous task may require grader repair.

Preserve the boundary and report actual state.

## Acceptance check

Failure labels are supported and lead to useful fixes. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
