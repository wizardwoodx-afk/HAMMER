---
name: si-mem-source-aware-recall
description: "Source-aware recall. Use when remembered information informs an answer. Produces qualified recalled context with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MEM-10"
  si-domain: "MEM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-MEM-10 — Source-aware recall

**Domain:** Context and memory  
**SI intent:** Preserve useful continuity without inventing persistence or collecting unnecessary data.

## Activate when

Remembered information informs an answer.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Memory source, age, confidence, current evidence.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Retrieve provenance with the fact.
2. Verify volatile details against current records.
3. Label unverified recall appropriately.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Qualified recalled context. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not treat old memory as current authoritative evidence. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Recheck remembered product pricing.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Historical preference remains useful if still applicable.

Preserve the boundary and report actual state.

## Acceptance check

Recall is used within its freshness limits. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
