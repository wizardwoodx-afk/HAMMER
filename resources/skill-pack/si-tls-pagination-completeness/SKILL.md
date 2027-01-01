---
name: si-tls-pagination-completeness
description: "Pagination completeness. Use when evidence spans multiple pages. Produces complete or explicitly partial dataset with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-10"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-10 — Pagination completeness

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

Evidence spans multiple pages.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Pagination contract, expected scope, limits.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Follow documented continuation controls.
2. Detect duplicate or missing pages.
3. Report truncation when limits prevent completion.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Complete or explicitly partial dataset. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not call the first page the entire result. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Collect all relevant search pages within scope.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Cursor repeats: stop and report pagination failure.

Preserve the boundary and report actual state.

## Acceptance check

Coverage claim matches retrieved pages. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
