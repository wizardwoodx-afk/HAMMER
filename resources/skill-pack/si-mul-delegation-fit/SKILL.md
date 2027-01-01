---
name: si-mul-delegation-fit
description: "Delegation fit. Use when a task might use several agents. Produces delegation decision with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-01"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-01 — Delegation fit

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

A task might use several agents.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Subtasks, independence, overhead, risk.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check whether parallel specialization adds real value.
2. Prefer a single workflow for tightly coupled work.
3. Delegate only bounded separable objectives.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Delegation decision. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

More agents do not inherently improve quality. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Independent source checks can be parallelized.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** One shared mutable file favors a single writer.

Preserve the boundary and report actual state.

## Acceptance check

Coordination cost is justified by task value. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
