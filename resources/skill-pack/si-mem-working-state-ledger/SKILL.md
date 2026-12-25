---
name: si-mem-working-state-ledger
description: "Working-state ledger. Use when a task spans many steps. Produces task-state ledger with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MEM-02"
  si-domain: "MEM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-MEM-02 — Working-state ledger

**Domain:** Context and memory  
**SI intent:** Preserve useful continuity without inventing persistence or collecting unnecessary data.

## Activate when

A task spans many steps.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Goal, completed work, blockers, next actions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Record minimal explicit state.
2. Update after verified milestones.
3. Separate planned from completed actions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Task-state ledger. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A note is not proof a side effect occurred. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Mark download complete only after file verification.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Interrupted write remains unresolved.

Preserve the boundary and report actual state.

## Acceptance check

State reflects actual execution evidence. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
