/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Dynamics 365 Finance
 *
 * Governed tool definitions (ToolSetEntry) for Microsoft Dynamics 365 Finance.
 *
 * Category: ERP & Finance
 * D365 Finance & Operations automation: vendor payments, expense, ledger.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Microsoft Dynamics 365 Finance. */
export function buildDynamics365Tools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'dynamics365.vendor_payment.list',
      name: 'List VendorPayment',
      description: 'List VendorPayment records from Microsoft Dynamics 365 Finance with query-time field projection.',
      requiredScopes: ['dynamics365:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, paymentId: { type: 'string', description: 'Payment journal line id' }, vendorAccount: { type: 'string', description: 'Vendor account' }, amount: { type: 'number', description: 'Payment amount' }, method: { type: 'string', description: 'Payment method' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'dynamics365.vendor_payment.get',
      name: 'Get VendorPayment',
      description: 'Fetch one VendorPayment from Microsoft Dynamics 365 Finance by id (field-level RBAC applies).',
      requiredScopes: ['dynamics365:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Payment journal line id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'dynamics365.expense_report.list',
      name: 'List ExpenseReport',
      description: 'List ExpenseReport records from Microsoft Dynamics 365 Finance with query-time field projection.',
      requiredScopes: ['dynamics365:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, reportId: { type: 'string', description: 'Expense report id' }, workerId: { type: 'string', description: 'Submitting worker' }, totalAmount: { type: 'number', description: 'Total claimed' }, policyFlags: { type: 'string', description: 'Policy violations detected' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'dynamics365.expense_report.get',
      name: 'Get ExpenseReport',
      description: 'Fetch one ExpenseReport from Microsoft Dynamics 365 Finance by id (field-level RBAC applies).',
      requiredScopes: ['dynamics365:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Expense report id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'dynamics365.returned_payments_followup',
      name: 'ReturnedPaymentsFollowup',
      description: 'Run returned payments followup over VendorPayment data in Microsoft Dynamics 365 Finance; read-only analysis with query-time authorization.',
      requiredScopes: ['dynamics365:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'dynamics365.payment_run_summary',
      name: 'PaymentRunSummary',
      description: 'Run payment run summary over VendorPayment data in Microsoft Dynamics 365 Finance; read-only analysis with query-time authorization.',
      requiredScopes: ['dynamics365:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'dynamics365.policy_violations_report',
      name: 'PolicyViolationsReport',
      description: 'Run policy violations report over ExpenseReport data in Microsoft Dynamics 365 Finance; read-only analysis with query-time authorization.',
      requiredScopes: ['dynamics365:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Microsoft Dynamics 365 Finance entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'VendorPayment':
      return ['amount', 'bankAccount'];
    case 'ExpenseReport':
      return ['workerId', 'totalAmount'];
    default:
      return [];
  }
}
