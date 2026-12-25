---
name: si-loc-script-and-input-support
description: "Script and input support. Use when users type with varied scripts. Produces script-capable flow with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-11"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-11 — Script and input support

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Users type with varied scripts.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Fonts, input methods, validation, storage.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Support relevant Unicode content and composition.
2. Avoid Latin-only assumptions in names.
3. Test actual script rendering and input workflows.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Script-capable flow. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not normalize away meaningful characters. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Tamil name survives entry, save, and display.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Combining characters need robust length handling.

Preserve the boundary and report actual state.

## Acceptance check

Supported text round-trips without corruption. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
