---
name: si-evl-held-out-evaluation
description: "Held-out evaluation. Use when changes are optimized against examples. Produces generalization check with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVL-08"
  si-domain: "EVL"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVL-08 — Held-out evaluation

**Domain:** Evaluation and quality engineering  
**SI intent:** Judge observed outcomes with calibrated tests rather than self-awarded quality.

## Activate when

Changes are optimized against examples.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Development set, unseen set, access control.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Separate tuning from independent assessment.
2. Protect held-out tasks from leakage.
3. Reassess on unseen cases before promotion.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Generalization check. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not repeatedly tune against the same claimed holdout. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** New skill is tested on untouched tasks.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Exposure contaminates holdout: replace or relabel it.

Preserve the boundary and report actual state.

## Acceptance check

Reported validation remains genuinely independent. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
