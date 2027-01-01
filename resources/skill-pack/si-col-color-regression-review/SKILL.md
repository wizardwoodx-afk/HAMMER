---
name: si-col-color-regression-review
description: "Color regression review. Use when tokens or themes change. Produces color regression record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-COL-13"
  si-domain: "COL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-COL-13 — Color regression review

**Domain:** Color logic and themes  
**SI intent:** Use semantic roles, measured contrast, and accessible state meaning.

## Activate when

Tokens or themes change.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Affected pairs, states, test results.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Recompute affected contrast pairs.
2. Inspect components and relevant states.
3. Block applicable regressions or record valid exceptions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Color regression record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not trust a palette change without downstream checks. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** New surface value triggers text and border review.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Nested layer changes interaction contrast.

Preserve the boundary and report actual state.

## Acceptance check

Changed tokens preserve applicable requirements. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [IBM Carbon: Color foundations](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/); [W3C: Understanding text contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum); [W3C: Understanding non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Contextual guidance, not certification or runtime proof.
