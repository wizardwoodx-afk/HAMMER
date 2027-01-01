---
name: si-evl-repeated-trial-reliability
description: "Repeated-trial reliability. Use when agent outputs vary between runs. Produces reliability assessment with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-09"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-09 — Repeated-trial reliability

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

Agent outputs vary between runs.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Task suite, seeds if supported, configurations.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Repeat relevant trials in isolated conditions.
2. Report observed consistency and uncertainty.
3. Distinguish occasional success from dependable success.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Reliability assessment. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not present one passing run as a reliability guarantee. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Run critical flow several times under fixed conditions.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Shared state can correlate failures or inflate success.

Preserve the boundary and report actual state.

## Acceptance check

Reliability statement reflects actual repeated observations. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
