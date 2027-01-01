---
name: si-tls-read-before-write
description: "Read-before-write. Use when an action modifies existing resources. Produces safe proposed update with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-07"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-07 — Read-before-write

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

An action modifies existing resources.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current state, desired change, resource identity.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Read the relevant current state.
2. Compute a targeted proposed change.
3. Revalidate identity and version before writing.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Safe proposed update. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not overwrite unknown state blindly. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Update one config key after reading the file.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Concurrent modification triggers a conflict check.

Preserve the boundary and report actual state.

## Acceptance check

Write respects the actual current target state. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
