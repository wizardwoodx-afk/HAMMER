---
name: si-prv-purpose-limitation
description: "Purpose limitation. Use when a workflow collects personal information. Produces purpose-bound data plan with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-01"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-01 — Purpose limitation

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

A workflow collects personal information.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

User goal, fields, processing purpose.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. State the legitimate task purpose.
2. Collect only information needed for it.
3. Prevent unrelated reuse without appropriate authority.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Purpose-bound data plan. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not expand profiling because data is available. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Support case collects the order ID, not unrelated contacts.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** New analytics purpose needs separate review.

Preserve the boundary and report actual state.

## Acceptance check

Data use remains linked to a legitimate scoped purpose. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
