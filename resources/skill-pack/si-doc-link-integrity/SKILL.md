---
name: si-doc-link-integrity
description: "Link integrity. Use when a file set contains internal references. Produces link validation findings with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-DOC-10"
  si-domain: "DOC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-DOC-10 — Link integrity

**Domain:** Documents and artifact craft  
**SI intent:** Deliver complete portable files with navigable structure and honest verification.

## Activate when

A file set contains internal references.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Markdown links, actual paths, anchors.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Resolve relative paths from their source file.
2. Check local targets and relevant anchors.
3. Separate local validation from external URL availability.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Link validation findings. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not claim external links were live-tested without fetching them. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Domain index points to existing skill paths.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Case-sensitive filesystem exposes a capitalization mistake.

Preserve the boundary and report actual state.

## Acceptance check

Internal navigation resolves correctly. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [Google developer documentation: Voice and tone](https://developers.google.com/style/tone); [Agent Skills specification](https://agentskills.io/specification). Contextual guidance, not certification or runtime proof.
