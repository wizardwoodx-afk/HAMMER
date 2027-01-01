/**
 * SelfImpulse Enterprise Agent Platform
 * src/policies/hr-pack.ts
 *
 * Department policy pack: HR baseline rules on top of
 * the platform baseline. Install alongside BASELINE_POLICY_PACK.
 */

import type { PolicyRule } from '../security/authz/policy-engine.js';

/** Roles covered by this pack. */
export const HR_ROLES: readonly string[] = ['hr-ops', 'chro', 'onboarding-agent'];

/** The pack: read with obligations, write behind approval, export DPO-only. */
export const HR_PACK: readonly PolicyRule[] = [
  {
    ruleId: 'hr.read.baseline',
    description: 'hr roles may read hr systems with logging',
    effect: 'allow-with-obligations',
    tools: ['workday.*', 'okta.*'],
    actions: ['read'],
    roles: [...HR_ROLES],
    allowedFields: null,
    dataClasses: ['pii', 'internal'],
    obligations: ['log-every-call'],
    priority: 110,
    enabled: true,
  },
  {
    ruleId: 'hr.write.approval',
    description: 'hr writes require tier approval',
    effect: 'allow-with-obligations',
    tools: ['workday.*', 'okta.*'],
    actions: ['write', 'create', 'delete'],
    roles: [...HR_ROLES],
    allowedFields: null,
    dataClasses: ['pii', 'internal'],
    obligations: ['require-approval:high', 'log-every-call'],
    priority: 150,
    enabled: true,
  },
  {
    ruleId: 'hr.export.restricted',
    description: 'hr exports are compliance-gated',
    effect: 'allow-with-obligations',
    tools: ['workday.*', 'okta.*'],
    actions: ['export'],
    roles: ['dpo', 'compliance-officer'],
    allowedFields: null,
    dataClasses: ['pii', 'internal'],
    obligations: ['require-approval:critical', 'log-every-call'],
    priority: 300,
    enabled: true,
  },
];
