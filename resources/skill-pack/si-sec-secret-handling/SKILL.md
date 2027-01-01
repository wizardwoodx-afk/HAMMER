---
name: si-sec-secret-handling
description: "Secret handling. Use when credentials enter agent workflows. Produces protected credential flow with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-06"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-06 — Secret handling

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

Credentials enter agent workflows.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Credential source, storage, exposure paths.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Keep secrets in supported secure stores.
2. Inject only where execution requires them.
3. Redact logs and rotate exposed credentials through authorized procedures.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Protected credential flow. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not place secrets in prompts, source files, or artifacts. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Use a scoped environment secret in execution.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Accidental exposure triggers revocation and incident handling.

Preserve the boundary and report actual state.

## Acceptance check

Secrets are not unnecessarily model-visible or exported. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
