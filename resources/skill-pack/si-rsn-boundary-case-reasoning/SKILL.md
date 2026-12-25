---
name: si-rsn-boundary-case-reasoning
description: "Boundary-case reasoning. Use when a method may fail at extremes. Produces boundary analysis with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-11"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-11 — Boundary-case reasoning

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

A method may fail at extremes.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Input domain, invariants, failure conditions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Test empty, maximum, minimum, and invalid cases.
2. Examine transitions between states.
3. Document supported boundaries.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Boundary analysis. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not infer robustness from a happy-path example. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Test empty file and oversized input.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Overflow risk requires explicit handling.

Preserve the boundary and report actual state.

## Acceptance check

Material edge conditions have defined behavior. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
