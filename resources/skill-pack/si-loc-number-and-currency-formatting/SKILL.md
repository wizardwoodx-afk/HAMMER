---
name: si-loc-number-and-currency-formatting
description: "Number and currency formatting. Use when values are shown across regions. Produces locale-appropriate values with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-07"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-07 — Number and currency formatting

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Values are shown across regions.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Value, currency code, locale, precision.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Format using the intended locale.
2. Keep the currency identity and units explicit.
3. Preserve underlying numeric meaning.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Locale-appropriate values. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not convert currency without sourced rates and dates. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** INR amount may use Indian digit grouping when appropriate.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Ambiguous dollar symbol needs currency identification.

Preserve the boundary and report actual state.

## Acceptance check

Formatting cannot change or obscure the value. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
