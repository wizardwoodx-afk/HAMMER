---
name: si-evo-versioned-skill-lifecycle
description: "Versioned skill lifecycle. Use when skills evolve across releases. Produces versioned skill record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-11"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-11 — Versioned skill lifecycle

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

Skills evolve across releases.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

IDs, versions, status, changelog.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Keep stable identifiers and meaningful version changes.
2. Record additions, deprecations, and migration needs.
3. Preserve discoverability of approved replacements.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Versioned skill record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not replace behavior silently under an unchanged approval. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Breaking output contract receives migration guidance.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Minor wording edit still records relevant release history.

Preserve the boundary and report actual state.

## Acceptance check

Users can identify and review the active version. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
