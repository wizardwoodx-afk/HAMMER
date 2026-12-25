---
name: si-sec-path-and-command-safety
description: "Path and command safety. Use when tools accept paths or process arguments. Produces constrained filesystem or process call with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-10"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-10 — Path and command safety

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

Tools accept paths or process arguments.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Allowed roots, argument schema, operation.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use structured arguments rather than raw shell strings.
2. Resolve and validate paths against scope.
3. Reject traversal and unsafe expansion.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Constrained filesystem or process call. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not rely on quoting alone as complete authorization. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Converter writes only within approved output directory.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Symlink can escape a naive path check.

Preserve the boundary and report actual state.

## Acceptance check

Actual resolved operation stays authorized. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
