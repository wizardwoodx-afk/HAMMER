---
name: si-evo-sandboxed-candidate-revision
description: "Sandboxed candidate revision. Use when an agent suggests improved instructions. Produces contained candidate change with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-05"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-05 — Sandboxed candidate revision

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

An agent suggests improved instructions.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Approved scope, baseline, candidate workspace.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Edit only the authorized candidate copy.
2. Keep security and evaluation controls out of scope.
3. Record a readable diff.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Contained candidate change. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not alter live policy or credentials autonomously. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Revise wording in one skill's sandbox branch.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Requested permission expansion needs separate approval.

Preserve the boundary and report actual state.

## Acceptance check

Candidate cannot silently change governing controls. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
