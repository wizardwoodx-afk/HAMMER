---
id: cs.ticket-resolution
title: End-to-end customer ticket resolution with policy-checked refunds
mission: End-to-end customer ticket resolution with policy-checked refunds
kind: workflow
description: End-to-end customer ticket resolution with policy-checked refunds
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools: []
---

# End-to-end customer ticket resolution with policy-checked refunds

Template id: `cs.ticket-resolution`

## s0 deterministic

Fetch customer record, order history and policy documents

No dependencies.

Tools: `salesforce.case.list`, `salesforce.account.list`

## s1 deterministic

Determine entitlement under refund policy (amount, window, prior refunds)

Depends on: `s0`

Tools: _none_

## s2 agentic

Draft resolution: refund amount, goodwill credit, or escalation with rationale

Depends on: `s1`

Tools: _none_

## s3 hybrid

Execute policy-checked refund if within entitlement matrix

Depends on: `s2`

Tools: `quickbooks.refund_receipt.list`

## s4 deterministic

Post resolution to case, notify customer and close

Depends on: `s3`

Tools: `salesforce.case.list`, `gmail.message.list`
