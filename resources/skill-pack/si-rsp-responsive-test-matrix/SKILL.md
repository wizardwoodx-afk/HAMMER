---
name: si-rsp-responsive-test-matrix
description: "Responsive test matrix. Use when a layout needs systematic review. Produces responsive QA matrix with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSP-13"
  si-domain: "RSP"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSP-13 — Responsive test matrix

**Domain:** Responsive layout and motion  
**SI intent:** Support actual devices, content, input modes, and user preferences.

## Activate when

A layout needs systematic review.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Browsers, sizes, input modes, content variants.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Select representative and failure-prone conditions.
2. Record actual tests and outcomes.
3. Track untested environments separately.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Responsive QA matrix. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim tested device coverage from an emulator alone. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Check long labels at intermediate widths.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Physical-device behavior may differ: disclose scope.

Preserve the boundary and report actual state.

## Acceptance check

Coverage claims match actual verification. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [web.dev: Learn Responsive Design](https://web.dev/learn/design); [web.dev: Responsive typography](https://web.dev/learn/design/typography); [W3C: Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Contextual guidance, not certification or runtime proof.
