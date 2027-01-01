---
name: si-tls-schema-aware-arguments
description: "Schema-aware arguments. Use when a tool requires structured parameters. Produces valid argument object with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-02"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-02 — Schema-aware arguments

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

A tool requires structured parameters.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Schema, user values, constraints.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Inspect required fields and types.
2. Map only supported values.
3. Validate ranges and identifiers before calling.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Valid argument object. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not invent unsupported parameters. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Pass an explicit timezone field if supported.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Ambiguous account ID requires clarification.

Preserve the boundary and report actual state.

## Acceptance check

Arguments satisfy schema and intended target. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
