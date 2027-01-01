---
name: si-uxd-confirmation-integrity
description: "Confirmation integrity. Use when a workflow reports completion. Produces accurate completion state with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-UXD-12"
  si-domain: "UXD"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-UXD-12 — Confirmation integrity

**Domain:** UX and interaction  
**SI intent:** Design understandable complete flows, not isolated attractive screens.

## Activate when

A workflow reports completion.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Actual outcome, identifiers, retained state.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Verify the operation's outcome.
2. Confirm what happened and relevant details.
3. Explain unresolved or partial status.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Accurate completion state. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not show success because an animation finished. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Saved status follows persisted data.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Backend failed despite UI transition: report failure.

Preserve the boundary and report actual state.

## Acceptance check

Confirmation corresponds to the real outcome. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
