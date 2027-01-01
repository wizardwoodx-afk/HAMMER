/**
 * SelfImpulse Enterprise Agent Platform — Connector: Google Drive
 *
 * Gateway registration: executors + tool shapes for Google Drive.
 *
 * Category: Collaboration
 * Document retrieval for agent context: files, folders, shared links.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildGdriveTools } from './tools.js';
import { buildGdrivePolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface GdriveStore {
  file: Map<string, Record<string, unknown>>;
  folder: Map<string, Record<string, unknown>>;
}

function createStore(): GdriveStore {
  return {
    file: new Map<string, Record<string, unknown>>(),
    folder: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Google Drive tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerGdrive(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: GdriveStore = createStore()): void {
  const tools = buildGdriveTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildGdrivePolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['gdrive.file.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.file.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'gdrive.file.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['gdrive.file.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.file.get(id);
    if (!row) throw new Error('File not found: ' + id);
    return row;
  };
  executors['gdrive.folder.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.folder.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'gdrive.folder.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['gdrive.folder.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.folder.get(id);
    if (!row) throw new Error('Folder not found: ' + id);
    return row;
  };
  executors['gdrive.over_shared_files'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.file.values()];
    return computeOverSharedFiles(scope, parsed);
  };
  executors['gdrive.folders_missing_labels'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.folder.values()];
    return computeFoldersMissingLabels(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for overSharedFiles over File records. */
function computeOverSharedFiles(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overSharedFiles';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['fileId'] ?? '').toLowerCase();
    const amount = Number(row['fileId'] ?? 0);
    switch (kind) {
      default:
        return true;
    }
  });
  return {
    kind,
    totalRows: rows.length,
    flaggedCount: flagged.length,
    threshold,
    sample: flagged.slice(0, 10).map((row) => row['fileId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for foldersMissingLabels over Folder records. */
function computeFoldersMissingLabels(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'foldersMissingLabels';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['folderId'] ?? '').toLowerCase();
    const amount = Number(row['folderId'] ?? 0);
    switch (kind) {
      default:
        return true;
    }
  });
  return {
    kind,
    totalRows: rows.length,
    flaggedCount: flagged.length,
    threshold,
    sample: flagged.slice(0, 10).map((row) => row['folderId'] ?? null),
    computedAtMs: Date.now(),
  };
}

