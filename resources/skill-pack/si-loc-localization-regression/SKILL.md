---
name: si-loc-localization-regression
description: "Localization regression. Use when source text or UI changes. Produces localization change report with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-14"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-14 — Localization regression

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Source text or UI changes.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Updated strings, glossary, layouts, locales.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify affected translations and contexts.
2. Retest formatting, direction, and overflow.
3. Block stale critical translations from release.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Localization change report. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume unchanged keys mean unchanged meaning. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Revised deletion warning triggers translation review.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Fallback language must not hide critical instructions.

Preserve the boundary and report actual state.

## Acceptance check

Supported locales retain accurate usable behavior. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
