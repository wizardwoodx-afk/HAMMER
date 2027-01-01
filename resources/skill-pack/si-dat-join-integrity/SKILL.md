---
name: si-dat-join-integrity
description: "Join integrity. Use when datasets must be combined. Produces validated joined dataset with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DAT-05"
  si-domain: "DAT"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DAT-05 — Join integrity

**Domain:** Data and analytical integrity  
**SI intent:** Use real data, preserve provenance, and make defensible interpretations.

## Activate when

Datasets must be combined.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Keys, cardinality, unmatched records.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check key uniqueness and intended join relationship.
2. Inspect unmatched and multiplied rows.
3. Verify totals and meanings after joining.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Validated joined dataset. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not ignore many-to-many row explosions. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** One-to-many order lines are expected.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Duplicate customer keys require resolution.

Preserve the boundary and report actual state.

## Acceptance check

Join cardinality and resulting totals are justified. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
