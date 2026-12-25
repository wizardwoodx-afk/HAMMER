---
name: si-rsp-intrinsic-layout
description: "Intrinsic layout. Use when a component relies on brittle fixed sizes. Produces resilient layout rules with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-02"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-02 — Intrinsic layout

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

A component relies on brittle fixed sizes.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Content, min/max constraints, container.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use flexible wrapping and intrinsic sizing.
2. Limit dimensions only for a clear purpose.
3. Test realistic extremes.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Resilient layout rules. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not hardcode heights that clip essential text. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Cards grow with variable descriptions.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Media keeps its aspect ratio without blocking flow.

Preserve the boundary and report actual state.

## Acceptance check

Content variation does not break the layout. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
