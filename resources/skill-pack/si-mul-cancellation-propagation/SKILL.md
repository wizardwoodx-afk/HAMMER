---
name: si-mul-cancellation-propagation
description: "Cancellation propagation. Use when a user stops or changes work. Produces coordinated cancellation status with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-10"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-10 — Cancellation propagation

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

A user stops or changes work.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Active workers, external jobs, side effects.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Signal cancellation through supported controls.
2. Stop new actions and collect known status.
3. Reconcile in-flight consequential operations.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Coordinated cancellation status. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim remote actions stopped without confirmation. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Cancel pending research workers.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Submitted payment may complete despite cancellation.

Preserve the boundary and report actual state.

## Acceptance check

Reported cancellation matches actual component state. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
