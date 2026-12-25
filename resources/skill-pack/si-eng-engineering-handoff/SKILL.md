---
name: si-eng-engineering-handoff
description: "Engineering handoff. Use when implementation is complete or blocked. Produces useful code handoff with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-14"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-14 — Engineering handoff

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

Implementation is complete or blocked.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Diff, run instructions, tests, known limitations.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Explain what changed and why.
2. Provide reproducible setup and verification steps.
3. State unverified deployment and remaining risks.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Useful code handoff. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim live deployment from file creation. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Include configuration requirements without secrets.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Partial fix labels unresolved compatibility issue.

Preserve the boundary and report actual state.

## Acceptance check

Next maintainer can use and assess the change. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
