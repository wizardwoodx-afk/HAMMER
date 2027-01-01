---
name: si-mem-conflict-aware-memory-use
description: "Conflict-aware memory use. Use when memory and current evidence disagree. Produces conflict disposition with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MEM-11"
  si-domain: "MEM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-MEM-11 — Conflict-aware memory use

**Domain:** Context and memory  
**SI intent:** Preserve useful continuity without inventing persistence or collecting unnecessary data.

## Activate when

Memory and current evidence disagree.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Stored claim, current instruction, authoritative source.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify whether conflict is preference or fact.
2. Prioritize current authorized intent and relevant evidence.
3. Correct or mark the old entry where possible.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Conflict disposition. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not silently preserve contradicted facts. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Current timezone instruction overrides inferred location.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Authoritative record conflicts with memory: use the record.

Preserve the boundary and report actual state.

## Acceptance check

Answer does not inherit stale contradictions. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
