---
name: si-tls-result-validation
description: "Result validation. Use when tool output enters reasoning or another tool. Produces validated result or explicit blocker with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-05"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-05 — Result validation

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

Tool output enters reasoning or another tool.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Expected schema, actual output, error state.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check schema and completion status.
2. Inspect content plausibility and provenance.
3. Reject malformed or insufficient output.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Validated result or explicit blocker. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not equate a successful transport code with a correct outcome. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** API 200 with an error object remains failure.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Partial pagination is not complete coverage.

Preserve the boundary and report actual state.

## Acceptance check

Result is fit for its claimed use. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
