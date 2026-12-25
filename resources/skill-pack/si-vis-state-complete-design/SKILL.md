---
name: si-vis-state-complete-design
description: "State-complete design. Use when only a happy-path screen is polished. Produces complete state set with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-VIS-12"
  si-domain: "VIS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-VIS-12 — State-complete design

**Domain:** Visual design and art direction  
**SI intent:** Make coherent purposeful decisions rather than template-driven decoration.

## Activate when

Only a happy-path screen is polished.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Flow, loading, empty, error, permission states.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Enumerate required states.
2. Design clear content and recovery for each.
3. Verify visual consistency across transitions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Complete state set. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not use invented live data to hide missing states. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Empty dashboard explains how to add data.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Permission-denied state avoids leaking restricted content.

Preserve the boundary and report actual state.

## Acceptance check

Required states are usable and coherent. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [IBM Carbon: Color foundations](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
