/**
 * SelfImpulse Enterprise Agent Platform — Connector: Google Drive
 *
 * Baseline RBAC/ABAC policy pack for the Google Drive connector.
 *
 * Category: Collaboration
 * Document retrieval for agent context: files, folders, shared links.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Google Drive. */
export const GDRIVE_ROLES = ['gdrive-viewer', 'gdrive-operator', 'gdrive-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildGdrivePolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'gdrive.file.viewer.read',
      description: 'Viewers may read File records',
      effect: 'allow-with-obligations',
      tools: ['gdrive.file.*'],
      actions: ['read'],
      roles: ['gdrive-viewer', 'gdrive-operator', 'gdrive-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:owners'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'gdrive.folder.viewer.read',
      description: 'Viewers may read Folder records',
      effect: 'allow-with-obligations',
      tools: ['gdrive.folder.*'],
      actions: ['read'],
      roles: ['gdrive-viewer', 'gdrive-operator', 'gdrive-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'gdrive.write.approval',
      description: 'Any write into Google Drive requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['gdrive.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['gdrive-operator', 'gdrive-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'gdrive.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['gdrive.*'],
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
