---
name: si-sec-least-privilege
description: "Least privilege. Use when an integration requests access. Produces scoped access configuration with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-03"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-03 — Least privilege

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

An integration requests access.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Task need, resources, permissions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Grant minimum necessary capabilities.
2. Scope credentials by tool and tenant.
3. Review access before new use cases.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Scoped access configuration. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Read-only access can still reveal sensitive information. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Order lookup cannot administer all accounts.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** New workflow needs separate permission review.

Preserve the boundary and report actual state.

## Acceptance check

Access is necessary, bounded, and enforceable. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
