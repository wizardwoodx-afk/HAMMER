---
name: si-sec-action-bound-approvals
description: "Action-bound approvals. Use when a sensitive operation needs consent. Produces enforced approval envelope with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-05"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-05 — Action-bound approvals

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

A sensitive operation needs consent.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Caller, target, parameters, expiry.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Bind approval to exact action details.
2. Verify integrity and permitted reuse.
3. Reject altered, expired, or out-of-scope invocations.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Enforced approval envelope. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Conversational yes alone is not reusable universal consent. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Approval names the exact recipient and attachment.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Changed amount invalidates the previous approval.

Preserve the boundary and report actual state.

## Acceptance check

Executed parameters match valid authorization. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
