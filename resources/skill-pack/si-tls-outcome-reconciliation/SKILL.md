---
name: si-tls-outcome-reconciliation
description: "Outcome reconciliation. Use when tool response and actual state may differ. Produces truthful operation status with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-14"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-14 — Outcome reconciliation

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

Tool response and actual state may differ.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Operation ID, response, authoritative state.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Query the authoritative outcome when safe.
2. Reconcile partial or ambiguous completion.
3. Report verified, failed, or unresolved status.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Truthful operation status. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not rely solely on model-generated success text. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Booking is confirmed in the reservation store.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** State lookup unavailable: outcome remains uncertain.

Preserve the boundary and report actual state.

## Acceptance check

Completion statement follows authoritative evidence. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
