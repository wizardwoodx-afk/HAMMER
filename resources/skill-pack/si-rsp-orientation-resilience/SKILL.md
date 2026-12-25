---
name: si-rsp-orientation-resilience
description: "Orientation resilience. Use when a device rotates or changes shape. Produces orientation-resilient interface with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-06"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-06 — Orientation resilience

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

A device rotates or changes shape.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Layout, essential content, orientation needs.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Allow relevant orientations unless essential constraints apply.
2. Recompute layout without losing state.
3. Test keyboard and viewport changes.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Orientation-resilient interface. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not lock orientation for cosmetic convenience. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Form remains usable after rotation.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Embedded specialized experience needs documented exception.

Preserve the boundary and report actual state.

## Acceptance check

State and functionality survive supported orientation changes. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
