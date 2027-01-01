---
name: si-mem-memory-deletion
description: "Memory deletion. Use when a user asks to forget information. Produces truthful deletion status with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MEM-08"
  si-domain: "MEM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-MEM-08 — Memory deletion

**Domain:** Context and memory  
**SI intent:** Preserve useful continuity without inventing persistence or collecting unnecessary data.

## Activate when

A user asks to forget information.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Stored entries, deletion capability, retention constraints.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Locate supported relevant records.
2. Delete through authorized controls.
3. Explain inaccessible stores or backup limitations.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Truthful deletion status. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not promise removal from systems outside access. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Delete the saved preference via memory API.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** No deletion tool: state the limitation.

Preserve the boundary and report actual state.

## Acceptance check

Deletion claim matches performed operations. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
