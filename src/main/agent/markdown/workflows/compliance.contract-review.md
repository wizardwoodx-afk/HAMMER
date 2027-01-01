---
id: compliance.contract-review
title: No-code multi-app compliance and contract review pipeline
mission: No-code multi-app compliance and contract review pipeline
kind: workflow
description: No-code multi-app compliance and contract review pipeline
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools: []
---

# No-code multi-app compliance and contract review pipeline

Template id: `compliance.contract-review`

## s0 deterministic

Collect contract from storage, email and ticketing systems

No dependencies.

Tools: `gdrive.file.list`, `gmail.message.list`, `jira.issue.list`

## s1 agentic

Extract clauses, parties, obligations and deadlines

Depends on: `s0`

Tools: _none_

## s2 deterministic

Evaluate clauses against the deterministic compliance rule pack

Depends on: `s1`

Tools: _none_

## s3 hybrid

Assemble findings report with citations for legal review

Depends on: `s2`

Tools: `docusign.template.list`
