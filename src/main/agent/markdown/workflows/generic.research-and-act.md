---
id: generic.research-and-act
title: Generic fallback: gather, analyze, act, report
mission: Generic fallback: gather, analyze, act, report
kind: workflow
description: Generic fallback: gather, analyze, act, report
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools: []
---

# Generic fallback: gather, analyze, act, report

Template id: `generic.research-and-act`

## s0 agentic

Gather required context from authorized sources

No dependencies.

Tools: _none_

## s1 agentic

Analyze inputs and produce findings

Depends on: `s0`

Tools: _none_

## s2 hybrid

Take the agreed action via governed tools

Depends on: `s1`

Tools: _none_

## s3 deterministic

Report outcome with evidence

Depends on: `s2`

Tools: _none_
