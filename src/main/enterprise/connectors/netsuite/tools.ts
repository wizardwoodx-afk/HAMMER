/**
 * SelfImpulse Enterprise Agent Platform — Connector: NetSuite
 *
 * Governed tool definitions (ToolSetEntry) for NetSuite.
 *
 * Category: ERP & Finance
 * NetSuite cloud ERP: vendor bills, journal approvals, account reconciliation.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for NetSuite. */
export function buildNetsuiteTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'netsuite.vendor_bill.list',
      name: 'List VendorBill',
      description: 'List VendorBill records from NetSuite with query-time field projection.',
      requiredScopes: ['netsuite:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, billId: { type: 'string', description: 'Bill internal id' }, vendorId: { type: 'string', description: 'Vendor id' }, amount: { type: 'number', description: 'Bill total' }, dueDate: { type: 'string', description: 'Payment due' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'netsuite.vendor_bill.get',
      name: 'Get VendorBill',
      description: 'Fetch one VendorBill from NetSuite by id (field-level RBAC applies).',
      requiredScopes: ['netsuite:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Bill internal id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'netsuite.account_reconciliation.list',
      name: 'List AccountReconciliation',
      description: 'List AccountReconciliation records from NetSuite with query-time field projection.',
      requiredScopes: ['netsuite:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, reconId: { type: 'string', description: 'Reconciliation id' }, account: { type: 'string', description: 'GL account' }, period: { type: 'string', description: 'Period' }, statementBalance: { type: 'number', description: 'Statement balance' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'netsuite.account_reconciliation.get',
      name: 'Get AccountReconciliation',
      description: 'Fetch one AccountReconciliation from NetSuite by id (field-level RBAC applies).',
      requiredScopes: ['netsuite:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Reconciliation id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'netsuite.overdue_buckets',
      name: 'OverdueBuckets',
      description: 'Run overdue buckets over VendorBill data in NetSuite; read-only analysis with query-time authorization.',
      requiredScopes: ['netsuite:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'netsuite.top_unmatched_breaks',
      name: 'TopUnmatchedBreaks',
      description: 'Run top unmatched breaks over AccountReconciliation data in NetSuite; read-only analysis with query-time authorization.',
      requiredScopes: ['netsuite:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for NetSuite entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'VendorBill':
      return ['amount'];
    case 'AccountReconciliation':
      return ['statementBalance', 'systemBalance', 'difference'];
    default:
      return [];
  }
}
