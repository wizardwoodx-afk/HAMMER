---
name: si-a11-focus-management
description: "Focus management. Use when navigation or overlays change context. Produces predictable focus behavior with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-A11-03"
  si-domain: "A11"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-A11-03 — Focus management

**Domain:** Accessibility and inclusion  
**SI intent:** Treat accessibility as task behavior and verified requirements, not a decorative badge.

## Activate when

Navigation or overlays change context.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current focus, destination, interaction state.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Keep focus visible and logically ordered.
2. Move focus only when justified.
3. Restore it after closing temporary contexts.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Predictable focus behavior. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not remove focus outlines without an adequate replacement. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Modal returns focus to its triggering control.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Removed trigger requires a sensible next location.

Preserve the boundary and report actual state.

## Acceptance check

Focus does not disappear or become trapped. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/); [W3C: Understanding text contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum); [W3C: Understanding non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Contextual guidance, not certification or runtime proof.
