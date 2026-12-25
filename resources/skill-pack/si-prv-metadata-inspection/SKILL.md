---
name: si-prv-metadata-inspection
description: "Metadata inspection. Use when a file may contain hidden sensitive details. Produces metadata-reviewed artifact with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-11"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-11 — Metadata inspection

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

A file may contain hidden sensitive details.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Document properties, comments, history, attachments.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Inspect relevant metadata with available tools.
2. Remove unnecessary hidden content through supported methods.
3. State the actual inspection scope.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Metadata-reviewed artifact. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim complete sanitization without appropriate inspection. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Remove author comments before external sharing.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Embedded objects may require separate review.

Preserve the boundary and report actual state.

## Acceptance check

Shared file has no known unnecessary sensitive metadata. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
