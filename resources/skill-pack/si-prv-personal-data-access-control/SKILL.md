---
name: si-prv-personal-data-access-control
description: "Personal-data access control. Use when private records enter tools or retrieval. Produces controlled private-data access with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-04"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-04 — Personal-data access control

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

Private records enter tools or retrieval.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Identity, resource, purpose, access policy.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Enforce access in trusted systems.
2. Scope retrieval to authorized records.
3. Test unauthorized and mistaken-identity cases.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Controlled private-data access. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A model instruction is not tenant isolation. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** User cannot retrieve another account's support messages.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Similar names do not establish identity.

Preserve the boundary and report actual state.

## Acceptance check

Only authorized personal data is exposed. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
