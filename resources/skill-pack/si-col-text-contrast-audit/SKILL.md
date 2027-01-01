---
name: si-col-text-contrast-audit
description: "Text contrast audit. Use when text appears on colored backgrounds. Produces measured text contrast findings with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-COL-03"
  si-domain: "COL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-COL-03 — Text contrast audit

**Domain:** Color logic and themes  
**SI intent:** Use semantic roles, measured contrast, and accessible state meaning.

## Activate when

Text appears on colored backgrounds.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Rendered colors, text size and weight, exceptions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Measure actual foreground-background contrast.
2. Apply WCAG AA 4.5:1 for ordinary text and 3:1 for qualifying large text.
3. Document applicable exceptions and repair failures.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Measured text contrast findings. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not round a failing ratio up to the threshold. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Normal body text uses a passing pair.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Logo exemption does not exempt nearby interface text.

Preserve the boundary and report actual state.

## Acceptance check

Applicable text pairs meet the defined requirement. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [IBM Carbon: Color foundations](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/); [W3C: Understanding text contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum); [W3C: Understanding non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Contextual guidance, not certification or runtime proof.
