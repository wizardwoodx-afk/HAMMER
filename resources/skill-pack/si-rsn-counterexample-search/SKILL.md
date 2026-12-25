---
name: si-rsn-counterexample-search
description: "Counterexample search. Use when a rule or claim seems universal. Produces counterexample-tested claim with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-04"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-04 — Counterexample search

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

A rule or claim seems universal.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Claim, scope, known cases.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify what would falsify the claim.
2. Test plausible boundary cases.
3. Narrow or reject overbroad wording.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Counterexample-tested claim. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not treat a few supporting examples as universal proof. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Test an always-safe parser with malformed input.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** A legitimate exception changes the stated rule.

Preserve the boundary and report actual state.

## Acceptance check

Claim survives or incorporates relevant exceptions. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
