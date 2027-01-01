---
name: si-tls-bounded-tool-retries
description: "Bounded tool retries. Use when a tool fails. Produces bounded recovery or blocker with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-TLS-09"
  si-domain: "TLS"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-TLS-09 — Bounded tool retries

**Domain:** Tools and integrations  
**SI intent:** Use explicit contracts, scoped authority, and verified outcomes.

## Activate when

A tool fails.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Failure class, idempotency, deadline.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Distinguish transient from permanent errors.
2. Retry only eligible operations within budget.
3. Reconcile uncertain side effects before another attempt.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Bounded recovery or blocker. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not blindly repeat payments or destructive writes. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Retry a transient read timeout.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Lost payment response requires state lookup.

Preserve the boundary and report actual state.

## Acceptance check

Recovery cannot duplicate unintended side effects. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
