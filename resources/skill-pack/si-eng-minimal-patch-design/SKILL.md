---
name: si-eng-minimal-patch-design
description: "Minimal patch design. Use when a code change is required. Produces focused patch plan with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-02"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-02 — Minimal patch design

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

A code change is required.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Bug or feature, interfaces, compatibility.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Choose the smallest complete change.
2. Preserve unrelated behavior and conventions.
3. Define regression checks before editing.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Focused patch plan. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not mix broad refactoring into a narrow fix. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Fix parser boundary without reformatting the repository.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Security flaw requires related validation changes.

Preserve the boundary and report actual state.

## Acceptance check

Patch scope is necessary and reviewable. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
