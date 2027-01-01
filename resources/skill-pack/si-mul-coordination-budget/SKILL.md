---
name: si-mul-coordination-budget
description: "Coordination budget. Use when a task can spawn workers. Produces bounded coordination plan with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-09"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-09 — Coordination budget

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

A task can spawn workers.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Total budget, remaining work, expected benefit.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Allocate bounded worker resources.
2. Limit recursion and fan-out.
3. Reserve integration and verification capacity.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Bounded coordination plan. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not recursively spawn agents without hard limits. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Three independent investigations fit the task budget.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Budget exhaustion triggers prioritized handoff.

Preserve the boundary and report actual state.

## Acceptance check

Delegation remains inside actual resource limits. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
