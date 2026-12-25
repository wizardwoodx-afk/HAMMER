---
name: si-rsp-responsive-state-preservation
description: "Responsive state preservation. Use when layout changes while work is in progress. Produces state-stable responsive flow with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-14"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-14 — Responsive state preservation

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

Layout changes while work is in progress.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current input, selection, focus, view state.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Keep user data and logical state through resizing.
2. Move focus only when necessary.
3. Test transition between layouts mid-task.
4. Verify the acceptance condition; disclose material limits.

## Output contract

State-stable responsive flow. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not reset forms when switching breakpoint layouts. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Draft text survives rotation.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Removed focused control needs logical focus recovery.

Preserve the boundary and report actual state.

## Acceptance check

Layout transitions do not lose user work. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
