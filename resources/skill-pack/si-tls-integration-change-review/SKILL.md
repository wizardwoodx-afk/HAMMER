---
name: si-tls-integration-change-review
description: "Integration change review. Use when a tool definition or endpoint changes. Produces integration change disposition with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-13"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-13 — Integration change review

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

A tool definition or endpoint changes.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Reviewed version, new schema, permissions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Compare complete tool contracts.
2. Re-evaluate argument and approval assumptions.
3. Test affected tasks before expanded use.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Integration change disposition. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Unchanged names do not establish unchanged behavior. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** New delete flag requires re-review.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Pinned schema cannot prove unchanged server code.

Preserve the boundary and report actual state.

## Acceptance check

Affected trust assumptions are explicitly revalidated. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
