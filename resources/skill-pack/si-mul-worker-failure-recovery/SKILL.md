---
name: si-mul-worker-failure-recovery
description: "Worker failure recovery. Use when a delegated task fails. Produces recovered or blocked subtask with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MUL-11"
  si-domain: "MUL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

> **OBSOLETE — archived, not a product feature.** This skill describes the
> retired sub-agent / crew / delegation system. SelfImpulse is one agent with
> two modes (CO-THINK / CO-WORK) and has no delegation, crew, specialists or
> sub-agents. Kept only as a historical record; do not activate as a current
> capability. See `PRODUCT.md`.

# SI-MUL-11 — Worker failure recovery

**Domain:** Multi-agent coordination  
**SI intent:** Delegate only when useful and preserve ownership, authority, and evidence.

## Activate when

A delegated task fails.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Partial output, failure cause, budget.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Preserve verified useful results.
2. Retry or reassign only with a justified changed route.
3. Keep ownership of unresolved requirements.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Recovered or blocked subtask. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not disguise missing worker output as complete coverage. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Unavailable source is reassigned to a different research route.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Repeated failure becomes an explicit blocker.

Preserve the boundary and report actual state.

## Acceptance check

Final artifact clearly accounts for incomplete subtasks. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
