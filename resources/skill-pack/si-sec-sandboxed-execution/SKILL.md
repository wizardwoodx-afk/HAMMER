---
name: si-sec-sandboxed-execution
description: "Sandboxed execution. Use when agent-generated code may run. Produces contained execution configuration with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-07"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-07 — Sandboxed execution

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

Agent-generated code may run.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Code, filesystem, network, privileges.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use a real restricted execution environment.
2. Limit resources and access to required paths.
3. Treat outputs as untrusted at downstream sinks.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Contained execution configuration. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A directory change or bare chroot is not sufficient isolation. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Conversion runs without unrelated home-directory access.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Network need must be explicitly allowed.

Preserve the boundary and report actual state.

## Acceptance check

Code cannot exceed the approved execution scope. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
