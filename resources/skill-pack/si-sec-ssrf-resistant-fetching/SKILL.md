---
name: si-sec-ssrf-resistant-fetching
description: "SSRF-resistant fetching. Use when an agent fetches user- or model-selected URLs. Produces controlled URL access with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-SEC-09"
  si-domain: "SEC"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-SEC-09 — SSRF-resistant fetching

**Domain:** Security and action integrity  
**SI intent:** Keep enforcement in trusted execution code and contain untrusted content.

## Activate when

An agent fetches user- or model-selected URLs.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

URL, resolver, allowed destinations, redirects.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Validate scheme and destination against policy.
2. Check resolved and redirected targets.
3. Block protected internal endpoints and unsafe transitions.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Controlled URL access. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

A syntactically valid URL is not necessarily safe. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Public-page fetch cannot reach cloud metadata.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** DNS or redirect changes require renewed validation.

Preserve the boundary and report actual state.

## Acceptance check

Fetch remains inside approved network boundaries. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [OWASP: LLM Prompt Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html); [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html); [NIST SP 800-218: Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final); [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
