---
name: si-evo-canary-deployment
description: "Canary deployment. Use when an approved change needs cautious rollout. Produces controlled rollout record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-09"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-09 — Canary deployment

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

An approved change needs cautious rollout.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Exposure plan, monitoring, rollback criteria.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Start with an authorized limited scope.
2. Compare observed quality and safety signals.
3. Expand only after defined review.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Controlled rollout record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not silently experiment on users without proper authority. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Internal pilot precedes broader release.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Critical issue triggers immediate containment.

Preserve the boundary and report actual state.

## Acceptance check

Exposure remains within approved limits. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
