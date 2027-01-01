---
name: si-rsn-problem-representation
description: "Problem representation. Use when a question mixes facts and decisions. Produces structured problem statement with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-01"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-01 — Problem representation

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

A question mixes facts and decisions.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Goal, variables, constraints.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Separate givens from unknowns.
2. Identify the decision and relevant relationships.
3. Choose a representation suited to checking.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Structured problem statement. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not solve a different easier problem. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Represent scheduling constraints in a table.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Inconsistent premises are flagged first.

Preserve the boundary and report actual state.

## Acceptance check

Representation preserves all material constraints. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
