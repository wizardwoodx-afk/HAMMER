---
id: secops.alert-triage
title: Security alert triage and low-risk remediation
mission: Security alert triage and low-risk remediation
kind: workflow
description: Security alert triage and low-risk remediation
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools: []
---

# Security alert triage and low-risk remediation

Template id: `secops.alert-triage`

## s0 deterministic

Fetch alert details and related asset inventory

No dependencies.

Tools: `servicenow.incident.list`, `entraId.user.list`

## s1 agentic

Correlate alert with recent changes, tickets and identity activity

Depends on: `s0`

Tools: `servicenow.incident.list`, `jira.issue.list`, `entraId.access_review.list`

## s2 deterministic

Classify severity and propose remediation per playbook

Depends on: `s1`

Tools: _none_

## s3 hybrid

Execute low-risk remediation (rotate exposed secret, revoke stale access)

Depends on: `s2`

Tools: `gitguardian.secret_incident.list`, `entraId.service_principal.list`

## s4 deterministic

Open follow-up ticket with full context and close alert

Depends on: `s3`

Tools: `servicenow.change_request.list`, `servicenow.cmdb_item.list`
