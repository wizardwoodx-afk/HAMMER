---
name: si-mul-authority-inheritance
description: "Authority inheritance. Use when a parent delegates access or actions. Produces scoped delegated authority with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-03"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-03 — Authority inheritance

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

A parent delegates access or actions.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Parent scope, worker permissions, user approval.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Limit worker permissions to permitted subset.
2. Preserve action-specific approvals.
3. Enforce limits in tool execution code.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Scoped delegated authority. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Delegation cannot expand the caller's permissions. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Read-only worker cannot modify records.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Parent permission revoked: worker access must update.

Preserve the boundary and report actual state.

## Acceptance check

Worker cannot exceed authorized scope. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
