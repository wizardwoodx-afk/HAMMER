/**
 * SelfImpulse Enterprise Agent Platform — Connector: QuickBooks Online
 *
 * Governed tool definitions (ToolSetEntry) for QuickBooks Online.
 *
 * Category: ERP & Finance
 * SMB finance operations: customer refunds, invoice status, expense review.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for QuickBooks Online. */
export function buildQuickbooksTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'quickbooks.customer.list',
      name: 'List Customer',
      description: 'List Customer records from QuickBooks Online with query-time field projection.',
      requiredScopes: ['quickbooks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, customerId: { type: 'string', description: 'QBO customer id' }, displayName: { type: 'string', description: 'Display name' }, email: { type: 'string', description: 'Email' }, balance: { type: 'number', description: 'Open balance' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'quickbooks.customer.get',
      name: 'Get Customer',
      description: 'Fetch one Customer from QuickBooks Online by id (field-level RBAC applies).',
      requiredScopes: ['quickbooks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'QBO customer id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'quickbooks.refund_receipt.list',
      name: 'List RefundReceipt',
      description: 'List RefundReceipt records from QuickBooks Online with query-time field projection.',
      requiredScopes: ['quickbooks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, refundId: { type: 'string', description: 'Refund receipt id' }, customerId: { type: 'string', description: 'Customer id' }, amount: { type: 'number', description: 'Refund amount' }, reason: { type: 'string', description: 'Refund reason' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'quickbooks.refund_receipt.get',
      name: 'Get RefundReceipt',
      description: 'Fetch one RefundReceipt from QuickBooks Online by id (field-level RBAC applies).',
      requiredScopes: ['quickbooks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Refund receipt id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'quickbooks.customers_with_overdue_balance',
      name: 'CustomersWithOverdueBalance',
      description: 'Run customers with overdue balance over Customer data in QuickBooks Online; read-only analysis with query-time authorization.',
      requiredScopes: ['quickbooks:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'quickbooks.entitlement_check',
      name: 'EntitlementCheck',
      description: 'Run entitlement check over RefundReceipt data in QuickBooks Online; read-only analysis with query-time authorization.',
      requiredScopes: ['quickbooks:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for QuickBooks Online entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Customer':
      return ['displayName', 'email', 'balance'];
    case 'RefundReceipt':
      return ['amount'];
    default:
      return [];
  }
}
