---
name: si-prv-deletion-verification
description: "Deletion verification. Use when personal information must be removed. Produces verified deletion report with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-07"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-07 — Deletion verification

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

Personal information must be removed.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Relevant stores, identifiers, deletion authority.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use supported deletion controls.
2. Verify accessible affected records.
3. Report exclusions, delays, and backup limits.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Verified deletion report. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim global erasure from one local action. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Delete indexed document and verify its retrieval removal.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Immutable backup follows documented retention limits.

Preserve the boundary and report actual state.

## Acceptance check

Reported scope matches actual deletion. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
