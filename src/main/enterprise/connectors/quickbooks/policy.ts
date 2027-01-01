/**
 * SelfImpulse Enterprise Agent Platform — Connector: QuickBooks Online
 *
 * Baseline RBAC/ABAC policy pack for the QuickBooks Online connector.
 *
 * Category: ERP & Finance
 * SMB finance operations: customer refunds, invoice status, expense review.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to QuickBooks Online. */
export const QUICKBOOKS_ROLES = ['qbo-viewer', 'qbo-operator', 'qbo-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildQuickbooksPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'quickbooks.customer.viewer.read',
      description: 'Viewers may read Customer records',
      effect: 'allow-with-obligations',
      tools: ['quickbooks.customer.*'],
      actions: ['read'],
      roles: ['qbo-viewer', 'qbo-operator', 'qbo-admin'],
      allowedFields: null,
      dataClasses: ['pii', 'financial'],
      obligations: ['log-every-call', 'mask-fields:displayName,email,balance'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'quickbooks.refund_receipt.viewer.read',
      description: 'Viewers may read RefundReceipt records',
      effect: 'allow-with-obligations',
      tools: ['quickbooks.refund_receipt.*'],
      actions: ['read'],
      roles: ['qbo-viewer', 'qbo-operator', 'qbo-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:amount'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'quickbooks.write.approval',
      description: 'Any write into QuickBooks Online requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['quickbooks.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['qbo-operator', 'qbo-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'quickbooks.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['quickbooks.*'],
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
