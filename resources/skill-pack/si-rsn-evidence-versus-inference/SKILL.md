---
name: si-rsn-evidence-versus-inference
description: "Evidence versus inference. Use when a conclusion combines observation and interpretation. Produces fact-inference distinction with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-02"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-02 — Evidence versus inference

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

A conclusion combines observation and interpretation.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Observations, assumptions, candidate conclusion.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Label direct observations.
2. Identify inferential steps and assumptions.
3. Bound the conclusion to available support.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Fact-inference distinction. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not call a plausible story an observed fact. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Traffic rose; the cause remains unverified.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Several explanations fit the same data.

Preserve the boundary and report actual state.

## Acceptance check

Conclusion does not overstate what was observed. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
