---
name: si-tls-browser-action-verification
description: "Browser action verification. Use when an agent uses a graphical interface. Produces verified interface outcome with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-11"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-11 — Browser action verification

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

An agent uses a graphical interface.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

User intent, page state, target control.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Inspect current state before acting.
2. Target the intended control precisely.
3. Verify resulting page and backend state where available.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Verified interface outcome. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A click is not proof the task succeeded. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Check saved settings after submission.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Confirmation banner conflicts with stored state: investigate.

Preserve the boundary and report actual state.

## Acceptance check

Claimed outcome is actually observed. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
