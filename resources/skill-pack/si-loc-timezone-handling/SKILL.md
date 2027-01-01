---
name: si-loc-timezone-handling
description: "Timezone handling. Use when scheduling or timestamps cross regions. Produces clear time conversion with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-08"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-08 — Timezone handling

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Scheduling or timestamps cross regions.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Instant, origin zone, destination zone.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use explicit timezone identifiers where supported.
2. Convert the actual instant.
3. Handle offset changes and ambiguous local times.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Clear time conversion. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume every region has a fixed annual offset. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** State Chennai time as Asia/Kolkata when useful.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** DST transition needs a valid disambiguation rule.

Preserve the boundary and report actual state.

## Acceptance check

Displayed times represent the intended instant. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
