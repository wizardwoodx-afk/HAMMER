/**
 * SelfImpulse Enterprise Agent Platform — Connector: AWS ECS / Fargate
 *
 * Baseline RBAC/ABAC policy pack for the AWS ECS / Fargate connector.
 *
 * Category: Compute & Sandboxes
 * Containerized heavy MCP tool execution in isolated task definitions.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to AWS ECS / Fargate. */
export const AWSFARGATE_ROLES = ['fargate-viewer', 'fargate-operator', 'fargate-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildAwsFargatePolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'awsFargate.task_definition.viewer.read',
      description: 'Viewers may read TaskDefinition records',
      effect: 'allow-with-obligations',
      tools: ['awsFargate.task_definition.*'],
      actions: ['read'],
      roles: ['fargate-viewer', 'fargate-operator', 'fargate-admin'],
      allowedFields: null,
      dataClasses: ['credentials'],
      obligations: ['log-every-call', 'mask-fields:secretsArn'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'awsFargate.fargate_task.viewer.read',
      description: 'Viewers may read FargateTask records',
      effect: 'allow-with-obligations',
      tools: ['awsFargate.fargate_task.*'],
      actions: ['read'],
      roles: ['fargate-viewer', 'fargate-operator', 'fargate-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:costUsd'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'awsFargate.write.approval',
      description: 'Any write into AWS ECS / Fargate requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['awsFargate.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['fargate-operator', 'fargate-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'awsFargate.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['awsFargate.*'],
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
