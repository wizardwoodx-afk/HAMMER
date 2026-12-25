---
name: si-mul-multi-agent-outcome-audit
description: "Multi-agent outcome audit. Use when a coordinated task is complete. Produces coordination audit record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-14"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-14 — Multi-agent outcome audit

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

A coordinated task is complete.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Artifacts, traces, permissions, acceptance.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Inspect actual integrated outcomes.
2. Review cross-agent information and authority flows.
3. Report executed checks and residual uncertainty.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Coordination audit record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not infer end-to-end success from all workers saying done. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Verify archive contents after worker handoffs.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** One worker used unavailable evidence: qualify affected claims.

Preserve the boundary and report actual state.

## Acceptance check

System-level result satisfies requirements and authority. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
