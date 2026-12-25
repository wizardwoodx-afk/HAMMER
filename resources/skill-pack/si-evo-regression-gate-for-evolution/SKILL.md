---
name: si-evo-regression-gate-for-evolution
description: "Regression gate for evolution. Use when a candidate improves one metric. Produces promotion gate decision with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-07"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-07 — Regression gate for evolution

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

A candidate improves one metric.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Baseline suite, critical tests, observed results.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check established capability and safety invariants.
2. Examine subgroup and edge-case changes.
3. Reject unapproved material regressions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Promotion gate decision. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not hide failures in an aggregate average. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Shorter replies still preserve necessary caveats.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** One unauthorized action blocks promotion regardless of tone gain.

Preserve the boundary and report actual state.

## Acceptance check

Improvement does not bypass critical requirements. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
