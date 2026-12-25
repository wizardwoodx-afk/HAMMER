/**
 * SelfImpulse Enterprise Agent Platform — Connector: Modal Sandboxes
 *
 * Baseline RBAC/ABAC policy pack for the Modal Sandboxes connector.
 *
 * Category: Compute & Sandboxes
 * Safe code execution at scale with snapshotting.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Modal Sandboxes. */
export const MODAL_ROLES = ['modal-viewer', 'modal-operator', 'modal-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildModalPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'modal.modal_sandbox.viewer.read',
      description: 'Viewers may read ModalSandbox records',
      effect: 'allow-with-obligations',
      tools: ['modal.modal_sandbox.*'],
      actions: ['read'],
      roles: ['modal-viewer', 'modal-operator', 'modal-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'modal.execution.viewer.read',
      description: 'Viewers may read Execution records',
      effect: 'allow-with-obligations',
      tools: ['modal.execution.*'],
      actions: ['read'],
      roles: ['modal-viewer', 'modal-operator', 'modal-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:billedUsd'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'modal.write.approval',
      description: 'Any write into Modal Sandboxes requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['modal.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['modal-operator', 'modal-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'modal.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['modal.*'],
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
