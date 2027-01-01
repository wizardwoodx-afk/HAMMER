---
name: si-dat-outlier-review
description: "Outlier review. Use when extreme observations influence results. Produces outlier disposition with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DAT-08"
  si-domain: "DAT"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DAT-08 — Outlier review

**Domain:** Data and analytical integrity  
**SI intent:** Use real data, preserve provenance, and make defensible interpretations.

## Activate when

Extreme observations influence results.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Raw values, domain plausibility, methods.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check errors and legitimate rare events.
2. Evaluate impact using justified methods.
3. Document exclusion or retention decisions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Outlier disposition. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not remove inconvenient observations silently. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Impossible negative age is investigated.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Rare genuine outage remains relevant.

Preserve the boundary and report actual state.

## Acceptance check

Treatment is transparent and domain-grounded. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
