---
name: si-rsn-sensitivity-analysis
description: "Sensitivity analysis. Use when a decision relies on uncertain assumptions. Produces sensitivity findings with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-09"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-09 — Sensitivity analysis

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

A decision relies on uncertain assumptions.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Key assumptions, plausible bounds, outcome.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify influential uncertain inputs.
2. Re-evaluate under justified alternatives.
3. State where the recommendation changes.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Sensitivity findings. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not present invented scenario assumptions as forecasts. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Compare project viability under stated cost ranges.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Small changes flip the decision: recommend more evidence.

Preserve the boundary and report actual state.

## Acceptance check

Fragile conclusions are visibly identified. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
