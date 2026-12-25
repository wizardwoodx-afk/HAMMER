---
name: si-rsn-calculation-verification
description: "Calculation verification. Use when an answer depends on arithmetic. Produces verified calculation with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-05"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-05 — Calculation verification

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

An answer depends on arithmetic.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Inputs, formula, units.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check formula and input meaning.
2. Use a suitable calculator for substantial computation.
3. Verify result through an independent check.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Verified calculation. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not report unrun computational checks. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Cross-check a percentage against its denominator.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Zero denominator requires a defined result.

Preserve the boundary and report actual state.

## Acceptance check

Formula, units, and result agree. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
