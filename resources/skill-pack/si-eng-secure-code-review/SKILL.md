---
name: si-eng-secure-code-review
description: "Secure code review. Use when a patch crosses trust boundaries. Produces security-focused review findings with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-12"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-12 — Secure code review

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

A patch crosses trust boundaries.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Diff, data flows, permissions, dependency use.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Inspect input-to-sink paths.
2. Check authentication, authorization, secrets, and error leakage.
3. Repair or escalate material risks.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Security-focused review findings. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Passing unit tests do not establish security. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Parameterized database query replaces string concatenation.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Framework protections need correct configuration.

Preserve the boundary and report actual state.

## Acceptance check

Relevant risks receive concrete disposition. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
