---
name: si-loc-locale-discovery
description: "Locale discovery. Use when formatting or language depends on locale. Produces locale configuration with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-LOC-01"
  si-domain: "LOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-LOC-01 — Locale discovery

**Domain:** Localization and cultural context  
**SI intent:** Preserve meaning, locale precision, and script behavior without stereotyping.

## Activate when

Formatting or language depends on locale.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Explicit preferences, region, task, system settings.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Use stated preferences before inference.
2. Ask only when locale changes the result.
3. Label defaults that materially affect interpretation.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Locale configuration. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not assume language, citizenship, or jurisdiction from location. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Use INR when requested for an Indian budget.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Cross-border contract needs explicit jurisdiction.

Preserve the boundary and report actual state.

## Acceptance check

Locale decisions have justified scope. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [W3C Internationalization: Quick tips](https://www.w3.org/International/quicktips/index); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Intuit Content Design: Voice and tone](https://contentdesign.intuit.com/voice-tone/). Contextual guidance, not certification or runtime proof.
