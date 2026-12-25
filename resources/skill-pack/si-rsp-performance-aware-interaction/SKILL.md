---
name: si-rsp-performance-aware-interaction
description: "Performance-aware interaction. Use when visual effects reduce responsiveness. Produces performance-conscious design with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-11"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-11 — Performance-aware interaction

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

Visual effects reduce responsiveness.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Device class, rendering cost, input latency.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Measure actual problematic behavior when possible.
2. Prefer lower-cost effects that preserve intent.
3. Retest interactions on representative conditions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Performance-conscious design. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not report performance numbers without measurement. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Reduce expensive blur on constrained devices.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** No profiling tool: label advice as a hypothesis.

Preserve the boundary and report actual state.

## Acceptance check

Optimization claims are evidence-backed. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
