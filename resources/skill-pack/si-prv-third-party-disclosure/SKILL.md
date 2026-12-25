---
name: si-prv-third-party-disclosure
description: "Third-party disclosure. Use when a tool sends information elsewhere. Produces scoped disclosure decision with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-09"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-09 — Third-party disclosure

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

A tool sends information elsewhere.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Recipient, fields, purpose, authority.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify the actual destination and data.
2. Validate necessity and approval.
3. Record the permitted disclosure without unnecessary payload logging.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Scoped disclosure decision. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not treat integration installation as universal sharing consent. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Confirm recipient before sending an attachment.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Embedded analytics endpoint may create unintended disclosure.

Preserve the boundary and report actual state.

## Acceptance check

Only authorized necessary data reaches intended recipients. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
