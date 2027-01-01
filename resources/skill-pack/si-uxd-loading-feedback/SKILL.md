---
name: si-uxd-loading-feedback
description: "Loading feedback. Use when an operation takes noticeable time. Produces truthful loading state with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-UXD-08"
  si-domain: "UXD"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-UXD-08 — Loading feedback

**Domain:** UX and interaction  
**SI intent:** Design understandable complete flows, not isolated attractive screens.

## Activate when

An operation takes noticeable time.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Known state, progress evidence, cancellation.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Show accurate pending status.
2. Use real progress only when measured.
3. Offer cancellation or timeout explanation when supported.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Truthful loading state. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not invent progress percentages or completion estimates. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Indeterminate status is used when progress is unknown.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Cancelled remote action may still require reconciliation.

Preserve the boundary and report actual state.

## Acceptance check

Feedback reflects actual execution state. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
