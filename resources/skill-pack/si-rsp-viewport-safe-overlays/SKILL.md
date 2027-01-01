---
name: si-rsp-viewport-safe-overlays
description: "Viewport-safe overlays. Use when dialogs or controls meet device edges. Produces usable overlay behavior with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-07"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-07 — Viewport-safe overlays

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

Dialogs or controls meet device edges.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Viewport, safe areas, virtual keyboard.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Keep actionable content within visible usable space.
2. Account for virtual keyboard and safe-area changes.
3. Provide internal scrolling when needed.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Usable overlay behavior. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not place the only action behind the keyboard. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Mobile dialog keeps submit reachable.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Large text requires scrollable modal content.

Preserve the boundary and report actual state.

## Acceptance check

Overlay remains operable in constrained viewports. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
