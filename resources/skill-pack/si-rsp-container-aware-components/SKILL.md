---
name: si-rsp-container-aware-components
description: "Container-aware components. Use when reusable UI appears in varied spaces. Produces container-resilient component with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-12"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-12 — Container-aware components

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

Reusable UI appears in varied spaces.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Component content, available container size.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Respond to actual component space.
2. Keep behavior independent of page assumptions.
3. Test narrow sidebars and wide content areas.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Container-resilient component. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume viewport width equals component width. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Card changes arrangement inside a narrow panel.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Nested containers need explicit test coverage.

Preserve the boundary and report actual state.

## Acceptance check

Component remains usable in supported placements. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
