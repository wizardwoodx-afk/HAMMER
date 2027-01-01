---
name: si-evo-rollback-readiness
description: "Rollback readiness. Use when an improved version may fail. Produces rollback runbook with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-10"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-10 — Rollback readiness

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

An improved version may fail.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Previous version, rollback route, triggers.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Preserve known approved artifacts.
2. Test or verify the supported recovery path.
3. Define who may trigger rollback and when.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Rollback runbook. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not promise reversal for irreversible external effects. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Revert skill routing to prior version.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Emails already sent cannot be rolled back.

Preserve the boundary and report actual state.

## Acceptance check

Recovery capability and limits are explicit. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
