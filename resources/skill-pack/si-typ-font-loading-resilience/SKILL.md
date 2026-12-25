---
name: si-typ-font-loading-resilience
description: "Font loading resilience. Use when web typography depends on external assets. Produces resilient font delivery with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TYP-09"
  si-domain: "TYP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TYP-09 — Font loading resilience

**Domain:** Typography and editorial systems  
**SI intent:** Create readable hierarchy that survives real content and user preferences.

## Activate when

Web typography depends on external assets.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Font files, loading strategy, fallback metrics.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Choose supported loading behavior.
2. Test blocked or delayed font requests.
3. Reduce disruptive shifts without hiding required content.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Resilient font delivery. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not rely on external fonts for essential symbols. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Text remains readable when font CDN fails.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Fallback metrics create overflow: adjust layout.

Preserve the boundary and report actual state.

## Acceptance check

Content stays usable during font failure. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Responsive typography](https://web.dev/learn/design/typography); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
