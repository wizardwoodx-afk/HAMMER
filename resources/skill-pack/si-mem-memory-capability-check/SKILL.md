---
name: si-mem-memory-capability-check
description: "Memory capability check. Use when a user asks the agent to remember. Produces truthful memory status with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MEM-04"
  si-domain: "MEM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-MEM-04 — Memory capability check

**Domain:** Context and memory  
**SI intent:** Preserve useful continuity without inventing persistence or collecting unnecessary data.

## Activate when

A user asks the agent to remember.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Available memory tools, storage scope, request.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Check whether persistence actually exists.
2. Explain scope and supported controls.
3. Store only authorized useful content if available.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Truthful memory status. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not promise future recall without persistence. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** No memory tool: suggest a user-maintained note.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Session-only state is labelled temporary.

Preserve the boundary and report actual state.

## Acceptance check

Persistence claims match system capabilities. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
