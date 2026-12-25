---
name: si-mem-tenant-context-isolation
description: "Tenant context isolation. Use when a system serves multiple users. Produces isolated context access with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-MEM-09"
  si-domain: "MEM"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-MEM-09 — Tenant context isolation

**Domain:** Context and memory  
**SI intent:** Preserve useful continuity without inventing persistence or collecting unnecessary data.

## Activate when

A system serves multiple users.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Authenticated identity, namespaces, retrieval filters.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Bind retrieval to authenticated scope.
2. Enforce access in storage and tools.
3. Test collisions and unauthorized lookup attempts.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Isolated context access. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Prompts alone cannot separate private tenants. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Workspace A cannot retrieve workspace B notes.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Similar names must not override tenant IDs.

Preserve the boundary and report actual state.

## Acceptance check

No unauthorized cross-user context is exposed. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html). Contextual guidance, not certification or runtime proof.
