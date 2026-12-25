---
name: si-eng-dependency-selection
description: "Dependency selection. Use when a task may add a package. Produces justified dependency choice with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-07"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-07 — Dependency selection

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

A task may add a package.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Required capability, maintenance, security, license.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check whether existing tools suffice.
2. Review package provenance and fitness.
3. Pin and test according to project policy.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Justified dependency choice. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not invent package names or install unreviewed tools. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Use standard library when adequate.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Necessary package has unresolved vulnerability: escalate.

Preserve the boundary and report actual state.

## Acceptance check

Dependency has a documented need and review. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
