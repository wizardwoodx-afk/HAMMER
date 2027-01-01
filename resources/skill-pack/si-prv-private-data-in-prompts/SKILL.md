---
name: si-prv-private-data-in-prompts
description: "Private data in prompts. Use when external model processing is proposed. Produces approved model input with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-08"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-08 — Private data in prompts

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

External model processing is proposed.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Data sensitivity, provider policy, task need.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Minimize and redact before transfer.
2. Check approved processing arrangements.
3. Avoid sending restricted content without authority.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Approved model input. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume all providers share the same retention terms. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Use aggregated counts rather than raw customer records.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Restricted record cannot leave approved environment.

Preserve the boundary and report actual state.

## Acceptance check

Transfer follows actual approved data policy. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
