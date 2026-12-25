---
name: si-rsn-reconsideration-trigger
description: "Reconsideration trigger. Use when a conclusion may become stale. Produces revisit condition with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-14"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-14 — Reconsideration trigger

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

A conclusion may become stale.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Decision, assumptions, change signals.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify facts that could reverse the choice.
2. Define a review trigger and owner.
3. Preserve the current evidence boundary.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Revisit condition. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not imply decisions update themselves. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Review integration after a breaking API release.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** No monitoring exists: provide a manual review condition.

Preserve the boundary and report actual state.

## Acceptance check

User knows when reassessment is warranted. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
