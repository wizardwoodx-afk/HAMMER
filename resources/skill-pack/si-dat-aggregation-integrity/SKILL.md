---
name: si-dat-aggregation-integrity
description: "Aggregation integrity. Use when data is summarized. Produces defensible aggregate with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DAT-07"
  si-domain: "DAT"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DAT-07 — Aggregation integrity

**Domain:** Data and analytical integrity  
**SI intent:** Use real data, preserve provenance, and make defensible interpretations.

## Activate when

Data is summarized.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Granularity, weights, groups, missing values.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Choose aggregation appropriate to meaning.
2. Preserve denominators and weighting.
3. Check subgroup and total consistency.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Defensible aggregate. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not average percentages without appropriate weights. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Compute overall rate from underlying counts.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Subgroup trends differ: inspect composition effects.

Preserve the boundary and report actual state.

## Acceptance check

Aggregate retains correct mathematical meaning. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
