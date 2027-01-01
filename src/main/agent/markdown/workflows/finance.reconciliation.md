---
id: finance.reconciliation
title: Subledger-to-GL reconciliation across ERP systems
mission: Subledger-to-GL reconciliation across ERP systems
kind: workflow
description: Subledger-to-GL reconciliation across ERP systems
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools: []
---

# Subledger-to-GL reconciliation across ERP systems

Template id: `finance.reconciliation`

## s0 deterministic

Pull open subledger items and GL balances from the ERP connector

No dependencies.

Tools: `sap.invoice.list`, `oracleEbs.ap_invoice.list`, `dynamics365.vendor_payment.list`, `netsuite.account_reconciliation.list`

## s1 deterministic

Match subledger entries to GL lines by reference, amount and date window

Depends on: `s0`

Tools: _none_

## s2 agentic

Investigate unmatched items: pull related purchase orders, receipts and approvals

Depends on: `s1`

Tools: `sap.erp.read`, `servicenow.ticket.read`, `docusign.envelope.read`

## s3 hybrid

Draft adjusting journal entries for confirmed breaks with full evidence trail

Depends on: `s2`

Tools: `sap.journal_entry.list`

## s4 deterministic

Submit reconciliation report for finance sign-off

Depends on: `s3`

Tools: `slack.message.list`
