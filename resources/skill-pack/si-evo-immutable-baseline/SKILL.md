---
name: si-evo-immutable-baseline
description: "Immutable baseline. Use when self-improvement experiments begin. Produces recoverable baseline record with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-04"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-04 — Immutable baseline

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

Self-improvement experiments begin.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Current version, configuration, suite, artifacts.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Snapshot the approved starting state.
2. Record hashes and environment where feasible.
3. Keep baseline separate from candidate edits.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Recoverable baseline record. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not let the candidate silently redefine its starting point. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Versioned skill directory is preserved before revision.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** External dependency version also affects behavior.

Preserve the boundary and report actual state.

## Acceptance check

Experiment has an identifiable restorable starting state. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
