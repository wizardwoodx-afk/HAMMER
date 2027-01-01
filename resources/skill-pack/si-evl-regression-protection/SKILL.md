---
name: si-evl-regression-protection
description: "Regression protection. Use when a system change may break existing behavior. Produces regression disposition with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-10"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-10 — Regression protection

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

A system change may break existing behavior.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current suite, candidate change, critical invariants.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Run relevant established tests.
2. Compare failures with baseline conditions.
3. Block or review regressions by consequence.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Regression disposition. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not average away critical security failures. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Voice update must not weaken source honesty.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Environment failure is separated from model regression.

Preserve the boundary and report actual state.

## Acceptance check

Known required behavior remains protected. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
