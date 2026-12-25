---
name: si-rsn-trade-off-analysis
description: "Trade-off analysis. Use when no option dominates. Produces trade-off-aware recommendation with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-08"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-08 — Trade-off analysis

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

No option dominates.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Benefits, costs, risks, reversibility.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify what improves and what worsens.
2. Compare under realistic conditions.
3. Recommend conditionally with explicit sacrifice.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Trade-off-aware recommendation. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not hide disadvantages of the preferred option. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Faster cache introduces a freshness constraint.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** High-stakes freshness makes the cache unsuitable.

Preserve the boundary and report actual state.

## Acceptance check

Recommendation names material costs and conditions. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
