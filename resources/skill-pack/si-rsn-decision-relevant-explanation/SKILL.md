---
name: si-rsn-decision-relevant-explanation
description: "Decision-relevant explanation. Use when a user needs justification. Produces concise reviewable rationale with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-RSN-13"
  si-domain: "RSN"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-RSN-13 — Decision-relevant explanation

**Domain:** Reasoning and decisions  
**SI intent:** Use explicit evidence, alternatives, and checks without exposing private reasoning traces.

## Activate when

A user needs justification.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Decision, criteria, evidence, uncertainty.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. State the conclusion and main supporting factors.
2. Include assumptions and key alternative.
3. Keep private reasoning traces and irrelevant deliberation out.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Concise reviewable rationale. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not fabricate detailed internal reasoning as evidence. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Explain why documented API stability matters.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Sensitive evidence uses protected references.

Preserve the boundary and report actual state.

## Acceptance check

Explanation is sufficient for informed review. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework). Contextual guidance, not certification or runtime proof.
