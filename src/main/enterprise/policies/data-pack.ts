/**
 * SelfImpulse Enterprise Agent Platform
 * src/policies/data-pack.ts
 *
 * Department policy pack: DATA baseline rules on top of
 * the platform baseline. Install alongside BASELINE_POLICY_PACK.
 */

import type { PolicyRule } from '../security/authz/policy-engine.js';

/** Roles covered by this pack. */
export const DATA_ROLES: readonly string[] = ['data-engineer', 'warehouse-architect', 'cto'];

/** The pack: read with obligations, write behind approval, export DPO-only. */
export const DATA_PACK: readonly PolicyRule[] = [
  {
    ruleId: 'data.read.baseline',
    description: 'data roles may read data systems with logging',
    effect: 'allow-with-obligations',
    tools: ['snowflake.*', 'databricks.*', 'msFabric.*', 'mongodb.*', 'confluent.*'],
    actions: ['read'],
    roles: [...DATA_ROLES],
    allowedFields: null,
    dataClasses: ['internal', 'confidential'],
    obligations: ['log-every-call'],
    priority: 110,
    enabled: true,
  },
  {
    ruleId: 'data.write.approval',
    description: 'data writes require tier approval',
    effect: 'allow-with-obligations',
    tools: ['snowflake.*', 'databricks.*', 'msFabric.*', 'mongodb.*', 'confluent.*'],
    actions: ['write', 'create', 'delete'],
    roles: [...DATA_ROLES],
    allowedFields: null,
    dataClasses: ['internal', 'confidential'],
    obligations: ['require-approval:high', 'log-every-call'],
    priority: 150,
    enabled: true,
  },
  {
    ruleId: 'data.export.restricted',
    description: 'data exports are compliance-gated',
    effect: 'allow-with-obligations',
    tools: ['snowflake.*', 'databricks.*', 'msFabric.*', 'mongodb.*', 'confluent.*'],
    actions: ['export'],
    roles: ['dpo', 'compliance-officer'],
    allowedFields: null,
    dataClasses: ['internal', 'confidential'],
    obligations: ['require-approval:critical', 'log-every-call'],
    priority: 300,
    enabled: true,
  },
];
