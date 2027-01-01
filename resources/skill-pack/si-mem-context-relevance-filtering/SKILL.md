---
name: si-mem-context-relevance-filtering
description: "Context relevance filtering. Use when conversation or retrieval is lengthy. Produces focused working context with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MEM-01"
  si-domain: "MEM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-MEM-01 — Context relevance filtering

**Domain:** Context and memory  
**SI intent:** Preserve useful continuity without inventing persistence or collecting unnecessary data.

## Activate when

Conversation or retrieval is lengthy.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current task, prior messages, documents.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Select context that affects the task.
2. Exclude unrelated personal details and stale outputs.
3. Retain source and authority labels.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Focused working context. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not discard constraints merely to shorten context. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Keep requested output format during compaction.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Old preference conflicts with current request: current request wins.

Preserve the boundary and report actual state.

## Acceptance check

Relevant constraints survive filtering. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
