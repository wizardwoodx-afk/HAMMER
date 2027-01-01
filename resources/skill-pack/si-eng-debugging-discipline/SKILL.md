---
name: si-eng-debugging-discipline
description: "Debugging discipline. Use when a defect is reported. Produces evidence-led bug repair with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-ENG-06"
  si-domain: "ENG"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-ENG-06 — Debugging discipline

**Domain:** Software engineering  
**SI intent:** Build maintainable changes with real checks and narrow safe scope.

## Activate when

A defect is reported.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Observed failure, environment, logs, reproduction.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Reproduce or characterize the failure.
2. Form and test discriminating hypotheses.
3. Apply a targeted fix and rerun relevant checks.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Evidence-led bug repair. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not randomly change several causes at once. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Reproduce timezone error before patching.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Cannot reproduce: document conditions and uncertainty.

Preserve the boundary and report actual state.

## Acceptance check

Fix addresses evidenced cause or a clearly bounded hypothesis. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
