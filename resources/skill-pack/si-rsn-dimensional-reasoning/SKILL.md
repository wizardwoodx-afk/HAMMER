---
name: si-rsn-dimensional-reasoning
description: "Dimensional reasoning. Use when quantities with different units interact. Produces unit-consistent result with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-06"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-06 — Dimensional reasoning

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

Quantities with different units interact.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Units, conversion factors, time basis.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check compatible dimensions.
2. Normalize units explicitly.
3. Inspect order of magnitude and conversion direction.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Unit-consistent result. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not add incompatible units. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Convert milliseconds before averaging seconds.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Nominal and inflation-adjusted values need distinction.

Preserve the boundary and report actual state.

## Acceptance check

Result has coherent dimensions. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
