/**
 * SelfImpulse Enterprise Agent Platform — Connector: Oracle E-Business Suite
 *
 * Governed tool definitions (ToolSetEntry) for Oracle E-Business Suite.
 *
 * Category: ERP & Finance
 * Legacy Oracle ERP operations: AP/AR automation, GL reconciliation, expense audit.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Oracle E-Business Suite. */
export function buildOracleEbsTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'oracleEbs.ap_invoice.list',
      name: 'List ApInvoice',
      description: 'List ApInvoice records from Oracle E-Business Suite with query-time field projection.',
      requiredScopes: ['oracleEbs:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, invoiceId: { type: 'number', description: 'AP invoice id' }, invoiceNum: { type: 'string', description: 'Invoice number' }, vendorId: { type: 'number', description: 'Vendor id' }, invoiceAmount: { type: 'number', description: 'Invoice amount' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oracleEbs.ap_invoice.get',
      name: 'Get ApInvoice',
      description: 'Fetch one ApInvoice from Oracle E-Business Suite by id (field-level RBAC applies).',
      requiredScopes: ['oracleEbs:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'AP invoice id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oracleEbs.gl_balance.list',
      name: 'List GlBalance',
      description: 'List GlBalance records from Oracle E-Business Suite with query-time field projection.',
      requiredScopes: ['oracleEbs:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, ledgerId: { type: 'number', description: 'Ledger id' }, periodName: { type: 'string', description: 'Period name' }, codeCombination: { type: 'string', description: 'Account code combination' }, enteredDr: { type: 'number', description: 'Entered debit' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oracleEbs.gl_balance.get',
      name: 'Get GlBalance',
      description: 'Fetch one GlBalance from Oracle E-Business Suite by id (field-level RBAC applies).',
      requiredScopes: ['oracleEbs:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Ledger id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oracleEbs.release_eligible_holds',
      name: 'ReleaseEligibleHolds',
      description: 'Run release eligible holds over ApInvoice data in Oracle E-Business Suite; read-only analysis with query-time authorization.',
      requiredScopes: ['oracleEbs:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oracleEbs.duplicate_invoice_check',
      name: 'DuplicateInvoiceCheck',
      description: 'Run duplicate invoice check over ApInvoice data in Oracle E-Business Suite; read-only analysis with query-time authorization.',
      requiredScopes: ['oracleEbs:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oracleEbs.trial_balance_diff',
      name: 'TrialBalanceDiff',
      description: 'Run trial balance diff over GlBalance data in Oracle E-Business Suite; read-only analysis with query-time authorization.',
      requiredScopes: ['oracleEbs:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oracleEbs.period_close_checklist',
      name: 'PeriodCloseChecklist',
      description: 'Run period close checklist over GlBalance data in Oracle E-Business Suite; read-only analysis with query-time authorization.',
      requiredScopes: ['oracleEbs:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Oracle E-Business Suite entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'ApInvoice':
      return ['invoiceAmount', 'amountPaid'];
    case 'GlBalance':
      return ['enteredDr', 'enteredCr', 'accountedDr', 'accountedCr'];
    default:
      return [];
  }
}
