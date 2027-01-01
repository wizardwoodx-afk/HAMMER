---
name: si-sec-security-telemetry
description: "Security telemetry. Use when agent activity needs monitoring. Produces privacy-conscious security logs with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-12"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-12 — Security telemetry

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

Agent activity needs monitoring.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Events, identity, scope, privacy policy.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Log security-relevant actions and decisions.
2. Redact secrets and unnecessary sensitive content.
3. Alert on actionable authorization anomalies.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Privacy-conscious security logs. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not log full prompts by default. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Record denied tool operation and scoped resource ID.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Third-party logs need provenance and integrity assessment.

Preserve the boundary and report actual state.

## Acceptance check

Logs support investigation without avoidable disclosure. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
