/**
 * SelfImpulse Enterprise Agent Platform
 * src/policies/security-pack.ts
 *
 * Department policy pack: SECURITY baseline rules on top of
 * the platform baseline. Install alongside BASELINE_POLICY_PACK.
 */

import type { PolicyRule } from '../security/authz/policy-engine.js';

/** Roles covered by this pack. */
export const SECURITY_ROLES: readonly string[] = ['soc-analyst', 'ciso', 'sec-ops-operator'];

/** The pack: read with obligations, write behind approval, export DPO-only. */
export const SECURITY_PACK: readonly PolicyRule[] = [
  {
    ruleId: 'security.read.baseline',
    description: 'security roles may read security systems with logging',
    effect: 'allow-with-obligations',
    tools: ['servicenow.*', 'entraId.*', 'okta.*', 'gitguardian.*', 'sailpoint.*', 'cyberarkIdira.*'],
    actions: ['read'],
    roles: [...SECURITY_ROLES],
    allowedFields: null,
    dataClasses: ['confidential', 'internal'],
    obligations: ['log-every-call'],
    priority: 110,
    enabled: true,
  },
  {
    ruleId: 'security.write.approval',
    description: 'security writes require tier approval',
    effect: 'allow-with-obligations',
    tools: ['servicenow.*', 'entraId.*', 'okta.*', 'gitguardian.*', 'sailpoint.*', 'cyberarkIdira.*'],
    actions: ['write', 'create', 'delete'],
    roles: [...SECURITY_ROLES],
    allowedFields: null,
    dataClasses: ['confidential', 'internal'],
    obligations: ['require-approval:high', 'log-every-call'],
    priority: 150,
    enabled: true,
  },
  {
    ruleId: 'security.export.restricted',
    description: 'security exports are compliance-gated',
    effect: 'allow-with-obligations',
    tools: ['servicenow.*', 'entraId.*', 'okta.*', 'gitguardian.*', 'sailpoint.*', 'cyberarkIdira.*'],
    actions: ['export'],
    roles: ['dpo', 'compliance-officer'],
    allowedFields: null,
    dataClasses: ['confidential', 'internal'],
    obligations: ['require-approval:critical', 'log-every-call'],
    priority: 300,
    enabled: true,
  },
];
