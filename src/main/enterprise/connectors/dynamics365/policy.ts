/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Dynamics 365 Finance
 *
 * Baseline RBAC/ABAC policy pack for the Microsoft Dynamics 365 Finance connector.
 *
 * Category: ERP & Finance
 * D365 Finance & Operations automation: vendor payments, expense, ledger.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Microsoft Dynamics 365 Finance. */
export const DYNAMICS365_ROLES = ['d365-viewer', 'd365-operator', 'd365-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildDynamics365PolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'dynamics365.vendor_payment.viewer.read',
      description: 'Viewers may read VendorPayment records',
      effect: 'allow-with-obligations',
      tools: ['dynamics365.vendor_payment.*'],
      actions: ['read'],
      roles: ['d365-viewer', 'd365-operator', 'd365-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:amount,bankAccount'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'dynamics365.expense_report.viewer.read',
      description: 'Viewers may read ExpenseReport records',
      effect: 'allow-with-obligations',
      tools: ['dynamics365.expense_report.*'],
      actions: ['read'],
      roles: ['d365-viewer', 'd365-operator', 'd365-admin'],
      allowedFields: null,
      dataClasses: ['pii', 'financial'],
      obligations: ['log-every-call', 'mask-fields:workerId,totalAmount'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'dynamics365.write.approval',
      description: 'Any write into Microsoft Dynamics 365 Finance requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['dynamics365.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['d365-operator', 'd365-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'dynamics365.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['dynamics365.*'],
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
