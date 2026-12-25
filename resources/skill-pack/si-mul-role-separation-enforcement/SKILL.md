---
name: si-mul-role-separation-enforcement
description: "Role-separation enforcement. Use when agents have different responsibilities. Produces enforced role model with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-13"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-13 — Role-separation enforcement

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

Agents have different responsibilities.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Roles, permissions, execution identities.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Implement role permissions in trusted systems.
2. Keep approval and execution duties appropriately separated.
3. Audit cross-role operations.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Enforced role model. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A role prompt alone is not access control. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Reviewer cannot modify production configuration.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Shared credential defeats role separation: fix it.

Preserve the boundary and report actual state.

## Acceptance check

Technical permissions match role boundaries. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
