---
name: si-eng-test-design
description: "Test design. Use when a change needs verification. Produces relevant test suite with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-05"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-05 — Test design

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

A change needs verification.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Requirements, failure risks, existing tests.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Write checks for required outcomes.
2. Include normal, boundary, and regression cases.
3. Keep tests independent and reproducible.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Relevant test suite. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not tailor tests only to the current implementation. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Parser test covers empty and malformed files.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Flaky external dependency needs controlled isolation.

Preserve the boundary and report actual state.

## Acceptance check

Tests detect meaningful incorrect behavior. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
