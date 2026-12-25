---
name: si-eng-migration-planning
description: "Migration planning. Use when stored data or interfaces must change. Produces migration runbook with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-09"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-09 — Migration planning

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

Stored data or interfaces must change.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current schema, compatibility, rollback, data volume.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Plan forward and recovery paths.
2. Separate reversible preparation from commitment.
3. Test representative migration and reconciliation.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Migration runbook. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not execute production migration without authorization. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Backfill verified before switching reads.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Irreversible transform needs explicit acceptance.

Preserve the boundary and report actual state.

## Acceptance check

Migration has validation and recovery strategy. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
