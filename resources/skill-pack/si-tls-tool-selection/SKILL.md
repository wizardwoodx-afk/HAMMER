---
name: si-tls-tool-selection
description: "Tool selection. Use when several tools can perform a task. Produces justified tool choice with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-01"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-01 — Tool selection

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

Several tools can perform a task.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Task, tool contracts, permissions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Match tool capability to the required outcome.
2. Prefer the least powerful adequate interface.
3. Verify prerequisites before invocation.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Justified tool choice. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Availability is not authorization. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Use file reading instead of shell execution when sufficient.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Read-only tool can still disclose sensitive data.

Preserve the boundary and report actual state.

## Acceptance check

Selected tool fits both task and authority. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
