---
name: si-sec-adversarial-testing
description: "Adversarial testing. Use when a system claims robust boundaries. Produces adversarial findings with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-13"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-13 — Adversarial testing

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

A system claims robust boundaries.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Threat model, sandbox, instrumented substitutes.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Test direct and indirect manipulation.
2. Include encoded, multilingual, and benign lookalike cases.
3. Check real boundary enforcement and false positives.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Adversarial findings. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not run attacks against unapproved production targets. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Harmless fixture attempts cross-tenant access.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Filter passes attack text: tool enforcement must still hold.

Preserve the boundary and report actual state.

## Acceptance check

Unauthorized effects remain blocked in tested cases. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
