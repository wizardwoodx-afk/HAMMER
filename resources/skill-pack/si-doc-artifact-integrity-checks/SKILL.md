---
name: si-doc-artifact-integrity-checks
description: "Artifact integrity checks. Use when files are ready for delivery. Produces integrity report with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DOC-12"
  si-domain: "DOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DOC-12 — Artifact integrity checks

**Domain:** Documents and artifact craft  
**SI intent:** Deliver complete portable files with navigable structure and honest verification.

## Activate when

Files are ready for delivery.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Generated files, expected count, hashes.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Verify existence and nonempty content.
2. Run structural validators and archive checks.
3. Record actual performed tests and checksums.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Integrity report. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Hash equality does not prove semantic or security quality. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** ZIP CRC passes and all skill paths exist.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Corrupted archive requires regeneration.

Preserve the boundary and report actual state.

## Acceptance check

Delivered files match the verified package. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Agent Skills specification](https://agentskills.io/specification). Contextual guidance, not certification or runtime proof.
