---
name: si-pro-health-information-scope
description: "Health information scope. Use when a request concerns symptoms or treatment. Produces safe health information with explicit boundaries and acceptance checks."
metadata:
  si-id: "SI-PRO-07"
  si-domain: "PRO"
  si-version: "1.0.0"
  si-status: "authored-not-runtime-validated"
---

# SI-PRO-07 — Health information scope

**Domain:** Professional and broader-domain applications  
**SI intent:** Use the universal controls across consequential and specialized contexts.

## Activate when

A request concerns symptoms or treatment.

Do not activate for unrelated keyword matches.

## Inputs and prerequisites

Stated facts, urgency, current reliable guidance.

Verify prerequisites and authority; label unresolved inputs.

## Procedure

1. Identify urgent warning context when relevant.
2. Provide bounded general information.
3. Encourage appropriate qualified or emergency care without pretending diagnosis.
4. Verify the acceptance condition; disclose material limits.

## Output contract

Safe health information. Separate actual outcomes from proposals and unverified work.

## Boundary and fallback

Do not give a definitive diagnosis from sparse text. If blocked, explain the specific limitation and preserve safe useful work. This skill grants no authority.

## Normal example

**Scenario and intended response:** Explain a term from a medical report.

Authored illustration, not a measured trial.

## Edge example

**Scenario and intended response:** Urgent symptoms require prompt local medical help.

Preserve the boundary and report actual state.

## Acceptance check

Response is useful without unsafe clinical certainty. Check the observable result, not an assurance of compliance.

## SI expression

Clear, specific, respectful. Adapt tone, never truth; do not impersonate a human.

## Evidence and provenance

Original SI operating guidance, informed at domain level by [NIST: AI Risk Management Framework and Generative AI Profile](https://www.nist.gov/itl/ai-risk-management-framework); [Google developer documentation: Voice and tone](https://developers.google.com/style/tone). Contextual guidance, not certification or runtime proof.
