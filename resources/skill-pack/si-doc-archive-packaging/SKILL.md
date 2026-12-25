---
name: si-doc-archive-packaging
description: "Archive packaging. Use when many files need distribution. Produces portable ZIP archive with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DOC-08"
  si-domain: "DOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DOC-08 — Archive packaging

**Domain:** Documents and artifact craft  
**SI intent:** Deliver complete portable files with navigable structure and honest verification.

## Activate when

Many files need distribution.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Final files, folder structure, exclusions.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Package only intended deliverables.
2. Use safe relative paths and preserve hierarchy.
3. Test archive integrity and extraction.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Portable ZIP archive. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not include secrets, caches, or build leftovers. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Library contains skills, guides, and validation tools.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Unsafe parent-directory paths are rejected.

Preserve the boundary and report actual state.

## Acceptance check

Archive extracts cleanly into one intended root. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Agent Skills specification](https://agentskills.io/specification). Contextual guidance, not certification or runtime proof.
