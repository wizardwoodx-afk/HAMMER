---
name: si-loc-bidirectional-layout
description: "Bidirectional layout. Use when content includes right-to-left scripts. Produces direction-aware layout with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-05"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-05 — Bidirectional layout

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Content includes right-to-left scripts.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Base direction, mixed strings, component layout.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Set semantic direction metadata appropriately.
2. Use logical layout properties.
3. Test mixed identifiers, numbers, and punctuation.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Direction-aware layout. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume all icons or all data should mirror. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Navigation follows supported RTL layout.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Email address inside RTL text needs isolation.

Preserve the boundary and report actual state.

## Acceptance check

Mixed-direction content remains understandable. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
