/**
 * SelfImpulse Enterprise Agent Platform
 * src/policies/legal-pack.ts
 *
 * Department policy pack: LEGAL baseline rules on top of
 * the platform baseline. Install alongside BASELINE_POLICY_PACK.
 */

import type { PolicyRule } from '../security/authz/policy-engine.js';

/** Roles covered by this pack. */
export const LEGAL_ROLES: readonly string[] = ['contract-reviewer', 'legal-counsel', 'dpo', 'clo'];

/** The pack: read with obligations, write behind approval, export DPO-only. */
export const LEGAL_PACK: readonly PolicyRule[] = [
  {
    ruleId: 'legal.read.baseline',
    description: 'legal roles may read legal systems with logging',
    effect: 'allow-with-obligations',
    tools: ['docusign.*', 'gdrive.*', 'sharepoint.*'],
    actions: ['read'],
    roles: [...LEGAL_ROLES],
    allowedFields: null,
    dataClasses: ['confidential', 'regulated-eu'],
    obligations: ['log-every-call'],
    priority: 110,
    enabled: true,
  },
  {
    ruleId: 'legal.write.approval',
    description: 'legal writes require tier approval',
    effect: 'allow-with-obligations',
    tools: ['docusign.*', 'gdrive.*', 'sharepoint.*'],
    actions: ['write', 'create', 'delete'],
    roles: [...LEGAL_ROLES],
    allowedFields: null,
    dataClasses: ['confidential', 'regulated-eu'],
    obligations: ['require-approval:high', 'log-every-call'],
    priority: 150,
    enabled: true,
  },
  {
    ruleId: 'legal.export.restricted',
    description: 'legal exports are compliance-gated',
    effect: 'allow-with-obligations',
    tools: ['docusign.*', 'gdrive.*', 'sharepoint.*'],
    actions: ['export'],
    roles: ['dpo', 'compliance-officer'],
    allowedFields: null,
    dataClasses: ['confidential', 'regulated-eu'],
    obligations: ['require-approval:critical', 'log-every-call'],
    priority: 300,
    enabled: true,
  },
];
