/**
 * SelfImpulse Enterprise Agent Platform
 * src/policies/finance-pack.ts
 *
 * Department policy pack: FINANCE baseline rules on top of
 * the platform baseline. Install alongside BASELINE_POLICY_PACK.
 */

import type { PolicyRule } from '../security/authz/policy-engine.js';

/** Roles covered by this pack. */
export const FINANCE_ROLES: readonly string[] = ['finance-analyst', 'finance-controller', 'cfo'];

/** The pack: read with obligations, write behind approval, export DPO-only. */
export const FINANCE_PACK: readonly PolicyRule[] = [
  {
    ruleId: 'finance.read.baseline',
    description: 'finance roles may read finance systems with logging',
    effect: 'allow-with-obligations',
    tools: ['sap.*', 'netsuite.*', 'oracleEbs.*', 'dynamics365.*', 'quickbooks.*'],
    actions: ['read'],
    roles: [...FINANCE_ROLES],
    allowedFields: null,
    dataClasses: ['financial', 'internal'],
    obligations: ['log-every-call'],
    priority: 110,
    enabled: true,
  },
  {
    ruleId: 'finance.write.approval',
    description: 'finance writes require tier approval',
    effect: 'allow-with-obligations',
    tools: ['sap.*', 'netsuite.*', 'oracleEbs.*', 'dynamics365.*', 'quickbooks.*'],
    actions: ['write', 'create', 'delete'],
    roles: [...FINANCE_ROLES],
    allowedFields: null,
    dataClasses: ['financial', 'internal'],
    obligations: ['require-approval:high', 'log-every-call'],
    priority: 150,
    enabled: true,
  },
  {
    ruleId: 'finance.export.restricted',
    description: 'finance exports are compliance-gated',
    effect: 'allow-with-obligations',
    tools: ['sap.*', 'netsuite.*', 'oracleEbs.*', 'dynamics365.*', 'quickbooks.*'],
    actions: ['export'],
    roles: ['dpo', 'compliance-officer'],
    allowedFields: null,
    dataClasses: ['financial', 'internal'],
    obligations: ['require-approval:critical', 'log-every-call'],
    priority: 300,
    enabled: true,
  },
];
