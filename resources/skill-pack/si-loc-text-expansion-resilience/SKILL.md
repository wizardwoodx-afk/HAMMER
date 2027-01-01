---
name: si-loc-text-expansion-resilience
description: "Text expansion resilience. Use when translation changes text length. Produces expansion-tolerant interface with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-10"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-10 — Text expansion resilience

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Translation changes text length.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Layout, target languages, controls.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Test longer and shorter realistic translations.
2. Allow wrapping and flexible containers.
3. Preserve full action meaning.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Expansion-tolerant interface. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not shorten warnings merely to fit a fixed mockup. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Long translated button label remains visible.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Narrow layout needs a different arrangement.

Preserve the boundary and report actual state.

## Acceptance check

Translation does not clip essential content. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
