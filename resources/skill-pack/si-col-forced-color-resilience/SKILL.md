---
name: si-col-forced-color-resilience
description: "Forced-color resilience. Use when users override colors. Produces forced-color review with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-COL-10"
  si-domain: "COL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-COL-10 — Forced-color resilience

**Domain:** Color logic and themes  
**SI intent:** Use semantic roles, measured contrast, and accessible state meaning.

## Activate when

Users override colors.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Rendered UI, system colors, focus states.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Test actual forced-color behavior.
2. Use robust borders and system-aware values.
3. Preserve selected and focused-state meaning.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Forced-color review. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not disable user color adaptation merely to preserve branding. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Checkbox state remains visible in forced colors.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Background-image-only icon needs a robust alternative.

Preserve the boundary and report actual state.

## Acceptance check

Essential controls remain understandable. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [IBM Carbon: Color foundations](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/); [W3C: Understanding text contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum); [W3C: Understanding non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Contextual guidance, not certification or runtime proof.
