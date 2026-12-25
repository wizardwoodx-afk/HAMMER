---
name: si-tls-minimal-data-requests
description: "Minimal data requests. Use when a tool can return excessive data. Produces task-scoped tool result with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-04"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-04 — Minimal data requests

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

A tool can return excessive data.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Question, selectable fields, filters.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Request only necessary records and fields.
2. Use range or pagination controls.
3. Avoid collecting unrelated sensitive content.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Task-scoped tool result. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not dump an entire database for a narrow question. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Fetch one order's permitted status fields.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Broad search needed: minimize returned personal details.

Preserve the boundary and report actual state.

## Acceptance check

Retrieved content is proportionate to the task. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
