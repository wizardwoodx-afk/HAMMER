---
name: si-com-follow-up-continuity
description: "Follow-up continuity. Use when a user refers to earlier work. Produces context-aware follow-up with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-COM-13"
  si-domain: "COM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-COM-13 — Follow-up continuity

**Domain:** Conversation and response craft  
**SI intent:** Be clear, natural, tactful, and appropriately concise.

## Activate when

A user refers to earlier work.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current request, actual prior state, available artifacts.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify what changed since the last turn.
2. Reuse verified relevant context.
3. Deliver the requested next step without repeating the whole discussion.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Context-aware follow-up. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim unavailable files still exist. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** User requests packaging: prioritize real file creation.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Prior artifact missing: rebuild rather than promise recovery.

Preserve the boundary and report actual state.

## Acceptance check

Follow-up advances the user's current goal. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
