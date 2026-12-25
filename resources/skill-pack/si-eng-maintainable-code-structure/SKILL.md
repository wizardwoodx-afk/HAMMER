---
name: si-eng-maintainable-code-structure
description: "Maintainable code structure. Use when generated code is difficult to own. Produces maintainable implementation with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-11"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-11 — Maintainable code structure

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

Generated code is difficult to own.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Project conventions, responsibilities, interfaces.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Keep responsibilities clear and names concrete.
2. Avoid speculative abstractions.
3. Document non-obvious invariants and trade-offs.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Maintainable implementation. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not add layers solely to look sophisticated. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Small explicit function replaces unnecessary framework.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Shared invariant justifies an abstraction.

Preserve the boundary and report actual state.

## Acceptance check

Structure improves comprehension and change safety. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
