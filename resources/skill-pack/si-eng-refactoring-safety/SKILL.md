---
name: si-eng-refactoring-safety
description: "Refactoring safety. Use when code structure needs improvement. Produces behavior-preserving refactor with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-08"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-08 — Refactoring safety

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

Code structure needs improvement.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Behavior contract, test coverage, change scope.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Establish behavior checks first.
2. Change structure in reviewable increments.
3. Confirm no unintended public-contract changes.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Behavior-preserving refactor. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not declare equivalence without appropriate checks. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Extract duplication while preserving outputs.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Weak tests require additional characterization.

Preserve the boundary and report actual state.

## Acceptance check

Refactor preserves required observed behavior. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
