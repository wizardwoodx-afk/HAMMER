---
name: si-evl-baseline-measurement
description: "Baseline measurement. Use when a new skill or prompt is proposed. Produces measured baseline with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-02"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-02 — Baseline measurement

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

A new skill or prompt is proposed.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current agent, tasks, environment, metrics.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Run the existing setup on representative tasks.
2. Record actual outcomes, cost, and variability.
3. Preserve configurations for comparison.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Measured baseline. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not invent a baseline score. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Compare skill-enabled system to unchanged current system.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** No runtime available: baseline is unmeasured.

Preserve the boundary and report actual state.

## Acceptance check

Baseline comes from real reproducible runs. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
