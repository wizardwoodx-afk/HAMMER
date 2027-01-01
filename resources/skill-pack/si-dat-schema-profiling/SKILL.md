---
name: si-dat-schema-profiling
description: "Schema profiling. Use when a dataset is unfamiliar. Produces dataset profile with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DAT-02"
  si-domain: "DAT"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DAT-02 — Schema profiling

**Domain:** Data and analytical integrity  
**SI intent:** Use real data, preserve provenance, and make defensible interpretations.

## Activate when

A dataset is unfamiliar.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Columns, types, units, keys, sample scope.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Inspect types and basic distributions.
2. Identify missingness, duplicates, and unexpected values.
3. Validate against domain constraints.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Dataset profile. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not infer a full population from an unlabelled sample. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Check date parsing and ID uniqueness.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Mixed units need explicit normalization.

Preserve the boundary and report actual state.

## Acceptance check

Profile identifies relevant quality risks. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
