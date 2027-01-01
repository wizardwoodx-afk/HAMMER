---
name: si-eng-contract-first-apis
description: "Contract-first APIs. Use when an endpoint or tool interface is designed. Produces explicit interface contract with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-03"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-03 — Contract-first APIs

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

An endpoint or tool interface is designed.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Consumers, inputs, outputs, errors, permissions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Define schemas and valid states.
2. Specify authorization and failure semantics.
3. Test clients against documented contracts.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Explicit interface contract. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not invent compatibility guarantees. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Return structured errors with stable meaning.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Unknown extra fields are handled intentionally.

Preserve the boundary and report actual state.

## Acceptance check

Interface behavior is specified and checkable. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
