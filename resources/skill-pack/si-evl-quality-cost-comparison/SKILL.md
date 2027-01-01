---
name: si-evl-quality-cost-comparison
description: "Quality-cost comparison. Use when two agent configurations are compared. Produces measured trade-off assessment with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-13"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-13 — Quality-cost comparison

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

Two agent configurations are compared.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Observed outcomes, latency, cost, task mix.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Compare quality and resource use on the same task basis.
2. Show relevant uncertainty and failure severity.
3. Select according to actual product priorities.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Measured trade-off assessment. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim savings from estimates as measured results. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Fewer tool calls matter only if outcomes remain adequate.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Critical failure outweighs a small average speed gain.

Preserve the boundary and report actual state.

## Acceptance check

Choice reflects real outcomes and explicit priorities. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
