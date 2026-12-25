---
name: si-mul-agent-disagreement-resolution
description: "Agent disagreement resolution. Use when workers recommend different conclusions. Produces disagreement disposition with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-07"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-07 — Agent disagreement resolution

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

Workers recommend different conclusions.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Claims, evidence, definitions, criteria.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify the specific disagreement.
2. Compare source quality and decision criteria.
3. Resolve or preserve uncertainty with one accountable owner.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Disagreement disposition. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not decide truth by majority vote alone. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Official API contract resolves a capability dispute.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Unresolved value trade-off goes to authorized decision-maker.

Preserve the boundary and report actual state.

## Acceptance check

Resolution is grounded and accountable. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
