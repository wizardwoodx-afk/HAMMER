---
name: si-evl-representative-task-suite
description: "Representative task suite. Use when evaluation coverage is being built. Produces relevant evaluation suite with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-03"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-03 — Representative task suite

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

Evaluation coverage is being built.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Real user needs, known failures, risk areas.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Include common tasks and consequential edge cases.
2. Cover different task lengths and input forms.
3. Preserve privacy and task provenance.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Relevant evaluation suite. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not call authored examples empirical user data. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Convert a real authorized failure into a regression task.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Rare high-impact event remains worth testing.

Preserve the boundary and report actual state.

## Acceptance check

Suite reflects intended use and material risk. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
