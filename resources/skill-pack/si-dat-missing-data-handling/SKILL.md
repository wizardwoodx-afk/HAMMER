---
name: si-dat-missing-data-handling
description: "Missing-data handling. Use when values are absent. Produces missing-data policy with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DAT-03"
  si-domain: "DAT"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DAT-03 — Missing-data handling

**Domain:** Data and analytical integrity  
**SI intent:** Use real data, preserve provenance, and make defensible interpretations.

## Activate when

Values are absent.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Missingness meaning, analysis goal, domain.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Distinguish unknown, not applicable, and true zero.
2. Choose a defensible handling method.
3. Report impact and assumptions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Missing-data policy. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not replace missing values with zero by default. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Unknown revenue stays missing.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Imputation requires explicit rationale and validation.

Preserve the boundary and report actual state.

## Acceptance check

Treatment preserves meaning and disclosed uncertainty. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
