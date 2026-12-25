/**
 * SelfImpulse Enterprise Agent Platform — Connector: Oracle E-Business Suite
 *
 * Baseline RBAC/ABAC policy pack for the Oracle E-Business Suite connector.
 *
 * Category: ERP & Finance
 * Legacy Oracle ERP operations: AP/AR automation, GL reconciliation, expense audit.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Oracle E-Business Suite. */
export const ORACLEEBS_ROLES = ['oracle-viewer', 'oracle-operator', 'oracle-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildOracleEbsPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'oracleEbs.ap_invoice.viewer.read',
      description: 'Viewers may read ApInvoice records',
      effect: 'allow-with-obligations',
      tools: ['oracleEbs.ap_invoice.*'],
      actions: ['read'],
      roles: ['oracle-viewer', 'oracle-operator', 'oracle-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:invoiceAmount,amountPaid'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'oracleEbs.gl_balance.viewer.read',
      description: 'Viewers may read GlBalance records',
      effect: 'allow-with-obligations',
      tools: ['oracleEbs.gl_balance.*'],
      actions: ['read'],
      roles: ['oracle-viewer', 'oracle-operator', 'oracle-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:enteredDr,enteredCr,accountedDr,accountedCr'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'oracleEbs.write.approval',
      description: 'Any write into Oracle E-Business Suite requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['oracleEbs.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['oracle-operator', 'oracle-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'oracleEbs.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['oracleEbs.*'],
      actions: ['export'],
      roles: ['dpo', 'compliance-officer'],
      allowedFields: null,
      dataClasses: ['pii', 'phi', 'financial', 'regulated-eu'],
      obligations: ['require-approval:critical', 'log-every-call'],
      priority: 300,
      enabled: true,
    },
  ];
}
