---
name: si-dat-deduplication
description: "Deduplication. Use when records may repeat. Produces deduplicated data and rules with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DAT-04"
  si-domain: "DAT"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DAT-04 — Deduplication

**Domain:** Data and analytical integrity  
**SI intent:** Use real data, preserve provenance, and make defensible interpretations.

## Activate when

Records may repeat.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Identity keys, timestamps, business rules.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Define what counts as the same entity or event.
2. Identify duplicates without merging valid repeats.
3. Preserve an audit of removals or merges.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Deduplicated data and rules. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not deduplicate people by name alone. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Repeated event ID is reviewed.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Two orders with identical amounts may both be valid.

Preserve the boundary and report actual state.

## Acceptance check

Rule removes true duplicates without unjustified loss. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
