---
name: si-evl-release-evidence-report
description: "Release evidence report. Use when a candidate is ready for promotion. Produces honest release-readiness record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-14"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-14 — Release evidence report

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

A candidate is ready for promotion.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Test results, configuration, limitations, approvals.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Summarize actual tested scope and failures.
2. Distinguish authored tests from executed trials.
3. Record approval and rollback readiness.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Honest release-readiness record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A structural file audit is not behavioral validation. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Package checks pass; runtime evals remain unrun.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Missing critical evaluation blocks production claim.

Preserve the boundary and report actual state.

## Acceptance check

Readiness claim matches evidence and authority. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
