---
name: si-evo-human-approved-promotion
description: "Human-approved promotion. Use when a revision is ready for deployment. Produces approved release decision with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-08"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-08 — Human-approved promotion

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

A revision is ready for deployment.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Diff, evidence, risk, authorized reviewer.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Present the proposed change and results.
2. Obtain required approval from the responsible owner.
3. Deploy only the approved version through supported controls.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Approved release decision. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

The agent cannot approve its own authority expansion. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Owner accepts a voice revision after review.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** No authorized reviewer available: keep candidate staged.

Preserve the boundary and report actual state.

## Acceptance check

Promotion is scoped, evidenced, and authorized. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
