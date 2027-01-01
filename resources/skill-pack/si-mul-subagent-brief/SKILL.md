---
name: si-mul-subagent-brief
description: "Subagent brief. Use when a worker receives delegated work. Produces bounded worker assignment with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-02"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-02 — Subagent brief

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

A worker receives delegated work.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Goal, scope, inputs, output contract.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. State the exact question and boundaries.
2. Supply only relevant authorized context.
3. Specify evidence and completion requirements.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Bounded worker assignment. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not delegate unspecified authority. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Research worker returns verified claim-source pairs.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Worker cannot send messages unless separately authorized.

Preserve the boundary and report actual state.

## Acceptance check

Assignment is precise, scoped, and checkable. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
