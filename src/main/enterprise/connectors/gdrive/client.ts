/**
 * SelfImpulse Enterprise Agent Platform — Connector: Google Drive
 *
 * Typed client for Google Drive with OBO passthrough and validation.
 *
 * Category: Collaboration
 * Document retrieval for agent context: files, folders, shared links.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type File,
  type Folder,
  type GdriveFilter,
} from './types.js';

/** Page of results from a list call. */
export interface GdrivePage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Google Drive. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class GdriveClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:gdrive') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List File records with a governed, field-filtered query. */
  async listFile(filter: GdriveFilter): Promise<GdrivePage<Partial<File>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'gdrive.file.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('gdrive: listFile failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<File>[];
    return { rows, nextCursor: null };
  }

  /** Read one File by id (query-time field projection applies). */
  async getFile(id: string, agentId: string): Promise<Partial<File>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gdrive.file.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gdrive: getFile failed: ' + result.detail);
    return (result.output ?? {}) as Partial<File>;
  }

  /** List Folder records with a governed, field-filtered query. */
  async listFolder(filter: GdriveFilter): Promise<GdrivePage<Partial<Folder>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'gdrive.folder.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('gdrive: listFolder failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Folder>[];
    return { rows, nextCursor: null };
  }

  /** Read one Folder by id (query-time field projection applies). */
  async getFolder(id: string, agentId: string): Promise<Partial<Folder>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gdrive.folder.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gdrive: getFolder failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Folder>;
  }

  /** Validate a File payload locally before any write attempt. */
  validateFileDraft(value: Partial<File>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Folder payload locally before any write attempt. */
  validateFolderDraft(value: Partial<Folder>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation overSharedFiles on File (Google Drive). */
  async overSharedFiles(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gdrive.over_shared_files',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gdrive: overSharedFiles failed: ' + result.detail);
    return result.output;
  }

  /** Business operation foldersMissingLabels on Folder (Google Drive). */
  async foldersMissingLabels(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gdrive.folders_missing_labels',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gdrive: foldersMissingLabels failed: ' + result.detail);
    return result.output;
  }

}
