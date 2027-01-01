---
name: si-evl-model-judge-calibration
description: "Model-judge calibration. Use when a subjective criterion uses an LLM judge. Produces calibrated judgment procedure with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-06"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-06 — Model-judge calibration

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

A subjective criterion uses an LLM judge.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Rubric, reference examples, human ratings.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Define separate observable dimensions.
2. Compare judgments with qualified human review.
3. Track disagreement and revise rubric before reliance.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Calibrated judgment procedure. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Judge confidence is not objective truth. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Assess clarity with anchored examples.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Judge lacks evidence: allow unknown rather than forced score.

Preserve the boundary and report actual state.

## Acceptance check

Use is bounded by measured agreement and limits. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
