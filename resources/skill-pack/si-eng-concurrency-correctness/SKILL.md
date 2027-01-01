---
name: si-eng-concurrency-correctness
description: "Concurrency correctness. Use when several operations share state. Produces concurrency-safe design with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-10"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-10 — Concurrency correctness

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

Several operations share state.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Shared resources, invariants, ordering.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify race and duplication hazards.
2. Use appropriate transactional or synchronization controls.
3. Test contention and retry behavior.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Concurrency-safe design. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume sequential behavior in production. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Version check prevents lost updates.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Distributed lock failure requires a defined safety response.

Preserve the boundary and report actual state.

## Acceptance check

Required invariants survive concurrent actions. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
