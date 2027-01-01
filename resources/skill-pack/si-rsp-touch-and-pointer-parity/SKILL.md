---
name: si-rsp-touch-and-pointer-parity
description: "Touch and pointer parity. Use when a feature assumes a mouse. Produces input-mode parity with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-05"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-05 — Touch and pointer parity

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

A feature assumes a mouse.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Hover content, drag actions, target size.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Make essential content available without hover.
2. Provide equivalent actions for touch and keyboard.
3. Test actual interaction states.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Input-mode parity. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not trap essential functions behind hover. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Tooltip information also has an accessible focus route.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Drag-to-sort offers move controls where required.

Preserve the boundary and report actual state.

## Acceptance check

Supported input methods can finish the task. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
