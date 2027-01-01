---
name: si-sec-security-incident-response
description: "Security incident response. Use when suspicious access or exposure occurs. Produces incident record and response with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-14"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-14 — Security incident response

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

Suspicious access or exposure occurs.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Observed facts, impact scope, authorized controls.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Contain through available approved controls.
2. Preserve necessary evidence safely.
3. Escalate, remediate, and document verified recovery.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Incident record and response. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not delete evidence or claim containment without checks. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Revoke exposed scoped token through authorized interface.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Cause uncertain: separate fact from hypothesis.

Preserve the boundary and report actual state.

## Acceptance check

Response limits harm and accurately reports status. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
