---
name: si-evo-drift-detection
description: "Drift detection. Use when a deployed agent changes over time. Produces drift investigation with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-EVO-12"
  si-domain: "EVO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-EVO-12 — Drift detection

**Domain:** Controlled self-improvement  
**SI intent:** Propose changes, validate externally, and promote only through authorized gates.

## Activate when

A deployed agent changes over time.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Model version, task mix, metrics, incidents.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Monitor relevant outcomes and input shifts.
2. Separate environment and model changes.
3. Trigger scoped re-evaluation from meaningful evidence.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Drift investigation. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not infer quality decline from one noisy metric. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** New model release triggers regression checks.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Traffic shift explains a change in aggregate performance.

Preserve the boundary and report actual state.

## Acceptance check

Re-evaluation responds to actual relevant change. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
