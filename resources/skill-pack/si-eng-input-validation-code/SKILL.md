---
name: si-eng-input-validation-code
description: "Input validation code. Use when software accepts external values. Produces validated input path with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-04"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-04 — Input validation code

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

Software accepts external values.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Data types, valid ranges, trust boundary.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Validate structurally and semantically at the boundary.
2. Reject or handle invalid input deliberately.
3. Test malformed, oversized, and unexpected cases.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Validated input path. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not rely solely on client-side checks. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Server rejects out-of-range quantities.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Unicode and encoded input need appropriate treatment.

Preserve the boundary and report actual state.

## Acceptance check

Invalid inputs cannot bypass required constraints. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
