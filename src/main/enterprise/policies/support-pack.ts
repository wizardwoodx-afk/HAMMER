/**
 * SelfImpulse Enterprise Agent Platform
 * src/policies/support-pack.ts
 *
 * Department policy pack: SUPPORT baseline rules on top of
 * the platform baseline. Install alongside BASELINE_POLICY_PACK.
 */

import type { PolicyRule } from '../security/authz/policy-engine.js';

/** Roles covered by this pack. */
export const SUPPORT_ROLES: readonly string[] = ['cs-agent', 'support-lead'];

/** The pack: read with obligations, write behind approval, export DPO-only. */
export const SUPPORT_PACK: readonly PolicyRule[] = [
  {
    ruleId: 'support.read.baseline',
    description: 'support roles may read support systems with logging',
    effect: 'allow-with-obligations',
    tools: ['salesforce.*', 'quickbooks.*', 'gmail.*'],
    actions: ['read'],
    roles: [...SUPPORT_ROLES],
    allowedFields: null,
    dataClasses: ['pii', 'financial'],
    obligations: ['log-every-call'],
    priority: 110,
    enabled: true,
  },
  {
    ruleId: 'support.write.approval',
    description: 'support writes require tier approval',
    effect: 'allow-with-obligations',
    tools: ['salesforce.*', 'quickbooks.*', 'gmail.*'],
    actions: ['write', 'create', 'delete'],
    roles: [...SUPPORT_ROLES],
    allowedFields: null,
    dataClasses: ['pii', 'financial'],
    obligations: ['require-approval:high', 'log-every-call'],
    priority: 150,
    enabled: true,
  },
  {
    ruleId: 'support.export.restricted',
    description: 'support exports are compliance-gated',
    effect: 'allow-with-obligations',
    tools: ['salesforce.*', 'quickbooks.*', 'gmail.*'],
    actions: ['export'],
    roles: ['dpo', 'compliance-officer'],
    allowedFields: null,
    dataClasses: ['pii', 'financial'],
    obligations: ['require-approval:critical', 'log-every-call'],
    priority: 300,
    enabled: true,
  },
];
