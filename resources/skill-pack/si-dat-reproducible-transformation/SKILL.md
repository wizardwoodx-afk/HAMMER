---
name: si-dat-reproducible-transformation
description: "Reproducible transformation. Use when analysis modifies source data. Produces reproducible analysis pipeline with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DAT-11"
  si-domain: "DAT"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DAT-11 — Reproducible transformation

**Domain:** Data and analytical integrity  
**SI intent:** Use real data, preserve provenance, and make defensible interpretations.

## Activate when

Analysis modifies source data.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Inputs, code, parameters, versions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Keep raw data unchanged where feasible.
2. Record transformations and dependencies.
3. Re-run checks to reproduce outputs.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Reproducible analysis pipeline. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not perform undocumented manual corrections. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Cleaning script records date conversion rules.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Restricted data needs controlled reproducibility.

Preserve the boundary and report actual state.

## Acceptance check

Authorized reviewer can reproduce relevant results. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
