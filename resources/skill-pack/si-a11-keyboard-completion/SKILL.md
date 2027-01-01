---
name: si-a11-keyboard-completion
description: "Keyboard completion. Use when a flow must work without a pointer. Produces keyboard-tested flow with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-A11-02"
  si-domain: "A11"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-A11-02 — Keyboard completion

**Domain:** Accessibility and inclusion  
**SI intent:** Treat accessibility as task behavior and verified requirements, not a decorative badge.

## Activate when

A flow must work without a pointer.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Interactive controls, focus order, task path.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Complete required tasks using keyboard alone.
2. Check activation and escape paths.
3. Repair unreachable controls or traps.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Keyboard-tested flow. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not infer keyboard support from click handlers. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Dialog opens, operates, and closes by keyboard.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Composite widget needs its documented navigation pattern.

Preserve the boundary and report actual state.

## Acceptance check

Required tasks are operable without a pointer. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/); [W3C: Understanding text contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum); [W3C: Understanding non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Contextual guidance, not certification or runtime proof.
