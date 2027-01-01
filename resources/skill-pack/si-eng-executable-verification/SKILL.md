---
name: si-eng-executable-verification
description: "Executable verification. Use when code is ready for handoff. Produces verification record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-13"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-13 — Executable verification

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

Code is ready for handoff.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Available environment, commands, expected behavior.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Run permitted relevant checks.
2. Record actual outputs and failures.
3. Separate unrun checks from passing results.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Verification record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not say tested when only code was inspected. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Report unit test command and observed result.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Missing dependency blocks execution: disclose it.

Preserve the boundary and report actual state.

## Acceptance check

Verification claims match performed checks. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
