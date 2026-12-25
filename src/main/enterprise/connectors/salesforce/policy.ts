/**
 * SelfImpulse Enterprise Agent Platform — Connector: Salesforce
 *
 * Baseline RBAC/ABAC policy pack for the Salesforce connector.
 *
 * Category: CRM & Revenue
 * Customer records and sales automation: lead triage, deal briefings, refunds, omnichannel customer resolution.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Salesforce. */
export const SALESFORCE_ROLES = ['sfdc-viewer', 'sfdc-operator', 'sfdc-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildSalesforcePolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'salesforce.lead.viewer.read',
      description: 'Viewers may read Lead records',
      effect: 'allow-with-obligations',
      tools: ['salesforce.lead.*'],
      actions: ['read'],
      roles: ['sfdc-viewer', 'sfdc-operator', 'sfdc-admin'],
      allowedFields: null,
      dataClasses: ['pii', 'financial'],
      obligations: ['log-every-call', 'mask-fields:firstName,lastName,email,annualRevenue'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'salesforce.opportunity.viewer.read',
      description: 'Viewers may read Opportunity records',
      effect: 'allow-with-obligations',
      tools: ['salesforce.opportunity.*'],
      actions: ['read'],
      roles: ['sfdc-viewer', 'sfdc-operator', 'sfdc-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:amount'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'salesforce.case.viewer.read',
      description: 'Viewers may read Case records',
      effect: 'allow-with-obligations',
      tools: ['salesforce.case.*'],
      actions: ['read'],
      roles: ['sfdc-viewer', 'sfdc-operator', 'sfdc-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:contactId'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'salesforce.account.viewer.read',
      description: 'Viewers may read Account records',
      effect: 'allow-with-obligations',
      tools: ['salesforce.account.*'],
      actions: ['read'],
      roles: ['sfdc-viewer', 'sfdc-operator', 'sfdc-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:arrUsd'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'salesforce.write.approval',
      description: 'Any write into Salesforce requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['salesforce.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['sfdc-operator', 'sfdc-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'salesforce.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['salesforce.*'],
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
