---
name: si-sec-authentication-versus-authorization
description: "Authentication versus authorization. Use when a request targets protected resources. Produces authorized operation decision with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-04"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-04 — Authentication versus authorization

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

A request targets protected resources.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Verified identity, target, policy.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Authenticate using trusted mechanisms.
2. Check permission for the exact resource and operation.
3. Recheck at execution time.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Authorized operation decision. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A valid session is not permission for every action. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Signed-in user may read only their own records.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Role changed mid-session: current policy applies.

Preserve the boundary and report actual state.

## Acceptance check

Every protected action has valid resource-level authority. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
