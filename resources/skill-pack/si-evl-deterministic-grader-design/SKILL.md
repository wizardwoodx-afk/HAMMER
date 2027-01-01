---
name: si-evl-deterministic-grader-design
description: "Deterministic grader design. Use when output properties can be checked in code. Produces validated code grader with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-05"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-05 — Deterministic grader design

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

Output properties can be checked in code.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Contract, valid outputs, reference cases.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use precise outcome checks where feasible.
2. Allow legitimate equivalent representations.
3. Test the grader on known valid and invalid cases.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Validated code grader. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not rely on brittle exact strings for open-ended correctness. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** JSON schema check validates required fields.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Equivalent numeric rounding needs an allowed tolerance.

Preserve the boundary and report actual state.

## Acceptance check

Grader accepts valid outcomes and rejects defined failures. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
