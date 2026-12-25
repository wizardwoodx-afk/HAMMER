---
name: si-loc-plural-and-grammatical-variation
description: "Plural and grammatical variation. Use when uI strings include variable counts. Produces grammatically valid messages with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-09"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-09 — Plural and grammatical variation

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

UI strings include variable counts.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Language rules, count, message context.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use locale-aware message patterns.
2. Avoid concatenated fragments that break grammar.
3. Test zero, one, and relevant plural forms.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Grammatically valid messages. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume English plural rules apply everywhere. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Message handles item count through localization tooling.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Gender or case requires full-sentence translation.

Preserve the boundary and report actual state.

## Acceptance check

Variable messages remain natural and correct. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
