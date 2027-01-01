---
name: si-prv-privacy-aware-observability
description: "Privacy-aware observability. Use when logs and evaluation traces contain user content. Produces controlled telemetry design with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRV-14"
  si-domain: "PRV"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRV-14 — Privacy-aware observability

**Domain:** Privacy and data governance  
**SI intent:** Collect less, disclose clearly, and enforce purpose-bound access.

## Activate when

Logs and evaluation traces contain user content.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Telemetry need, sensitive fields, retention.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Collect minimal diagnostic detail.
2. Use redaction and access controls.
3. Review retention and evaluator access.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Controlled telemetry design. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Debugging need does not justify indiscriminate full logging. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Store operation metadata instead of document contents.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Hard-to-debug issue may need time-limited approved capture.

Preserve the boundary and report actual state.

## Acceptance check

Observability preserves necessary utility with bounded exposure. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
