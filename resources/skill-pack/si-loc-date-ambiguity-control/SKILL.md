---
name: si-loc-date-ambiguity-control
description: "Date ambiguity control. Use when dates may be misread. Produces unambiguous date presentation with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-06"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-06 — Date ambiguity control

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Dates may be misread.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Original date, locale, audience, timezone.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Prefer unambiguous readable formats for consequential dates.
2. Preserve timezone and effective-date meaning.
3. Avoid guessing ambiguous numeric input.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Unambiguous date presentation. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not silently interpret 03/04 without context. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Use 31 October 2026 in an international report.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Imported ambiguous date needs clarification.

Preserve the boundary and report actual state.

## Acceptance check

Date meaning is recoverable and correct. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
