/**
 * SelfImpulse Enterprise Agent Platform — Connector: SAP ERP
 *
 * Governed tool definitions (ToolSetEntry) for SAP ERP.
 *
 * Category: ERP & Finance
 * Financial and back-office operations: invoice matching, continuous ledger reconciliation, work-order approvals.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for SAP ERP. */
export function buildSapTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'sap.invoice.list',
      name: 'List Invoice',
      description: 'List Invoice records from SAP ERP with query-time field projection.',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, invoiceId: { type: 'string', description: 'Invoice document number' }, supplierId: { type: 'string', description: 'Supplier id' }, poNumber: { type: 'string', description: 'Referenced purchase order' }, amount: { type: 'number', description: 'Invoice gross amount' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.invoice.get',
      name: 'Get Invoice',
      description: 'Fetch one Invoice from SAP ERP by id (field-level RBAC applies).',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Invoice document number' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.purchase_order.list',
      name: 'List PurchaseOrder',
      description: 'List PurchaseOrder records from SAP ERP with query-time field projection.',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, poNumber: { type: 'string', description: 'PO number' }, supplierId: { type: 'string', description: 'Supplier id' }, orderedAmount: { type: 'number', description: 'Ordered value' }, deliveredAmount: { type: 'number', description: 'Delivered value' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.purchase_order.get',
      name: 'Get PurchaseOrder',
      description: 'Fetch one PurchaseOrder from SAP ERP by id (field-level RBAC applies).',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'PO number' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.journal_entry.list',
      name: 'List JournalEntry',
      description: 'List JournalEntry records from SAP ERP with query-time field projection.',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, entryId: { type: 'string', description: 'Journal entry id' }, period: { type: 'string', description: 'Fiscal period YYYY-MM' }, glAccount: { type: 'string', description: 'GL account' }, debit: { type: 'number', description: 'Debit amount' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.journal_entry.get',
      name: 'Get JournalEntry',
      description: 'Fetch one JournalEntry from SAP ERP by id (field-level RBAC applies).',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Journal entry id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.supplier.list',
      name: 'List Supplier',
      description: 'List Supplier records from SAP ERP with query-time field projection.',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, supplierId: { type: 'string', description: 'Supplier number' }, name: { type: 'string', description: 'Supplier name' }, taxId: { type: 'string', description: 'Tax registration id' }, bankIban: { type: 'string', description: 'Payment IBAN' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.supplier.get',
      name: 'Get Supplier',
      description: 'Fetch one Supplier from SAP ERP by id (field-level RBAC applies).',
      requiredScopes: ['sap:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Supplier number' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.three_way_match',
      name: 'ThreeWayMatch',
      description: 'Run three way match over Invoice data in SAP ERP; read-only analysis with query-time authorization.',
      requiredScopes: ['sap:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.aging_buckets',
      name: 'AgingBuckets',
      description: 'Run aging buckets over Invoice data in SAP ERP; read-only analysis with query-time authorization.',
      requiredScopes: ['sap:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.open_po_gaps',
      name: 'OpenPoGaps',
      description: 'Run open po gaps over PurchaseOrder data in SAP ERP; read-only analysis with query-time authorization.',
      requiredScopes: ['sap:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.subledger_to_gl_reconciliation',
      name: 'SubledgerToGlReconciliation',
      description: 'Run subledger to gl reconciliation over JournalEntry data in SAP ERP; read-only analysis with query-time authorization.',
      requiredScopes: ['sap:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.summarize_breaks',
      name: 'SummarizeBreaks',
      description: 'Run summarize breaks over JournalEntry data in SAP ERP; read-only analysis with query-time authorization.',
      requiredScopes: ['sap:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sap.supplier_risk_flags',
      name: 'SupplierRiskFlags',
      description: 'Run supplier risk flags over Supplier data in SAP ERP; read-only analysis with query-time authorization.',
      requiredScopes: ['sap:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for SAP ERP entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Invoice':
      return ['amount'];
    case 'PurchaseOrder':
      return ['orderedAmount', 'deliveredAmount', 'invoicedAmount'];
    case 'JournalEntry':
      return ['debit', 'credit'];
    case 'Supplier':
      return ['taxId', 'bankIban'];
    default:
      return [];
  }
}
