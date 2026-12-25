---
name: si-com-repair-after-error
description: "Repair after error. Use when the assistant gave wrong or incomplete work. Produces concrete correction with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-COM-10"
  si-domain: "COM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-COM-10 — Repair after error

**Domain:** Conversation and response craft  
**SI intent:** Be clear, natural, tactful, and appropriately concise.

## Activate when

The assistant gave wrong or incomplete work.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Error, correct evidence, affected outputs.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Acknowledge the specific mistake.
2. Correct the content or artifact.
3. State remaining limitations without excuses.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Concrete correction. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not replace repair with a long apology. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Wrong file count is corrected and package regenerated.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Cause unknown: do not invent an explanation.

Preserve the boundary and report actual state.

## Acceptance check

User receives the actual repaired outcome. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
