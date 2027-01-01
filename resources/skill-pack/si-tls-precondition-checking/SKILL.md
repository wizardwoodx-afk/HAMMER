---
name: si-tls-precondition-checking
description: "Precondition checking. Use when an action requires existing state. Produces precondition result with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-03"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-03 — Precondition checking

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

An action requires existing state.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Required resources, authorization, dependencies.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Verify prerequisites in trusted state.
2. Resolve missing inputs safely.
3. Block execution if a required condition fails.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Precondition result. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not infer state from conversational claims alone. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Check file exists before converting it.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Prior approval expired: reacquire it.

Preserve the boundary and report actual state.

## Acceptance check

Action begins only with valid prerequisites. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
