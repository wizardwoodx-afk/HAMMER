/**
 * SelfImpulse Enterprise Agent Platform — Connector: Google Drive
 *
 * Governed tool definitions (ToolSetEntry) for Google Drive.
 *
 * Category: Collaboration
 * Document retrieval for agent context: files, folders, shared links.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Google Drive. */
export function buildGdriveTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'gdrive.file.list',
      name: 'List File',
      description: 'List File records from Google Drive with query-time field projection.',
      requiredScopes: ['gdrive:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, fileId: { type: 'string', description: 'File id' }, name: { type: 'string', description: 'File name' }, mimeType: { type: 'string', description: 'MIME type' }, owners: { type: 'string', description: 'Owner accounts' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gdrive.file.get',
      name: 'Get File',
      description: 'Fetch one File from Google Drive by id (field-level RBAC applies).',
      requiredScopes: ['gdrive:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'File id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gdrive.folder.list',
      name: 'List Folder',
      description: 'List Folder records from Google Drive with query-time field projection.',
      requiredScopes: ['gdrive:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, folderId: { type: 'string', description: 'Folder id' }, name: { type: 'string', description: 'Folder name' }, fileCount: { type: 'number', description: 'Contained files' }, aclEntries: { type: 'string', description: 'ACL entries' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gdrive.folder.get',
      name: 'Get Folder',
      description: 'Fetch one Folder from Google Drive by id (field-level RBAC applies).',
      requiredScopes: ['gdrive:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Folder id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gdrive.over_shared_files',
      name: 'OverSharedFiles',
      description: 'Run over shared files over File data in Google Drive; read-only analysis with query-time authorization.',
      requiredScopes: ['gdrive:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gdrive.folders_missing_labels',
      name: 'FoldersMissingLabels',
      description: 'Run folders missing labels over Folder data in Google Drive; read-only analysis with query-time authorization.',
      requiredScopes: ['gdrive:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Google Drive entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'File':
      return ['owners'];
    case 'Folder':
      return [];
    default:
      return [];
  }
}
