---
name: si-prv-redaction-quality
description: "Redaction quality. Use when content must be shared with less detail. Produces redacted artifact with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-05"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-05 — Redaction quality

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

Content must be shared with less detail.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Sensitive spans, context, recipient need.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Remove direct identifiers and unnecessary indirect clues.
2. Preserve task-relevant meaning.
3. Inspect residual re-identification and hidden metadata risks.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Redacted artifact. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim anonymity from name removal alone. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Remove email and identifying case details from example.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Unique event combination may still identify someone.

Preserve the boundary and report actual state.

## Acceptance check

Shared detail is proportionate and residual risk disclosed. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
