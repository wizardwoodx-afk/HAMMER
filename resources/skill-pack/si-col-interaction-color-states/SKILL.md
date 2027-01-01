---
name: si-col-interaction-color-states
description: "Interaction color states. Use when controls need hover, focus, and active states. Produces interaction color specification with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-COL-07"
  si-domain: "COL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-COL-07 — Interaction color states

**Domain:** Color logic and themes  
**SI intent:** Use semantic roles, measured contrast, and accessible state meaning.

## Activate when

Controls need hover, focus, and active states.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Control role, state model, input methods.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Define each state's meaning and visibility.
2. Keep focus distinct from selection.
3. Verify keyboard and touch behavior.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Interaction color specification. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Hover styling alone cannot signal essential state. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Focus ring remains visible on selected control.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Touch lacks hover: provide an equivalent route.

Preserve the boundary and report actual state.

## Acceptance check

States are distinguishable across input methods. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [IBM Carbon: Color foundations](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/); [W3C: Understanding text contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum); [W3C: Understanding non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Contextual guidance, not certification or runtime proof.
