---
name: si-sec-supply-chain-review
description: "Supply-chain review. Use when an agent installs tools or dependencies. Produces reviewed dependency intake with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-11"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-11 — Supply-chain review

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

An agent installs tools or dependencies.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Publisher, package, version, integrity, permissions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Verify provenance and exact package identity.
2. Review relevant code and dependency risks.
3. Pin or approve changes under policy.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Reviewed dependency intake. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Popularity or a matching name does not prove trust. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Check package spelling and publisher before installation.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Unchanged schema cannot prove unchanged remote behavior.

Preserve the boundary and report actual state.

## Acceptance check

Installed components pass the defined review. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
