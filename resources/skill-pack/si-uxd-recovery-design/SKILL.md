---
name: si-uxd-recovery-design
description: "Recovery design. Use when a task fails midway. Produces recoverable failure state with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-UXD-07"
  si-domain: "UXD"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-UXD-07 — Recovery design

**Domain:** UX and interaction  
**SI intent:** Design understandable complete flows, not isolated attractive screens.

## Activate when

A task fails midway.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Preserved state, failure reason, retry options.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Explain the failure and retained work.
2. Offer the safest relevant recovery.
3. Reconcile uncertain side effects before retry.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Recoverable failure state. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not require users to repeat unnecessary work. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Failed upload permits retry without re-entering metadata.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Payment uncertain: check status instead of charging again.

Preserve the boundary and report actual state.

## Acceptance check

Recovery preserves work and avoids duplicate harm. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
