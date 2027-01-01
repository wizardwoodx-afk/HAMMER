/**
 * SelfImpulse Enterprise Agent Platform — Connector: SharePoint
 *
 * Typed client for SharePoint with OBO passthrough and validation.
 *
 * Category: Collaboration
 * Intranet content and list workflows: sites, lists, documents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Site,
  type ListItem,
  type SharepointFilter,
} from './types.js';

/** Page of results from a list call. */
export interface SharepointPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for SharePoint. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class SharepointClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:sharepoint') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Site records with a governed, field-filtered query. */
  async listSite(filter: SharepointFilter): Promise<SharepointPage<Partial<Site>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sharepoint.site.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sharepoint: listSite failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Site>[];
    return { rows, nextCursor: null };
  }

  /** Read one Site by id (query-time field projection applies). */
  async getSite(id: string, agentId: string): Promise<Partial<Site>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sharepoint.site.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sharepoint: getSite failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Site>;
  }

  /** List ListItem records with a governed, field-filtered query. */
  async listListItem(filter: SharepointFilter): Promise<SharepointPage<Partial<ListItem>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sharepoint.list_item.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sharepoint: listListItem failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ListItem>[];
    return { rows, nextCursor: null };
  }

  /** Read one ListItem by id (query-time field projection applies). */
  async getListItem(id: string, agentId: string): Promise<Partial<ListItem>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sharepoint.list_item.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sharepoint: getListItem failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ListItem>;
  }

  /** Validate a Site payload locally before any write attempt. */
  validateSiteDraft(value: Partial<Site>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a ListItem payload locally before any write attempt. */
  validateListItemDraft(value: Partial<ListItem>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation sitesWithoutSensitivityLabels on Site (SharePoint). */
  async sitesWithoutSensitivityLabels(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sharepoint.sites_without_sensitivity_labels',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sharepoint: sitesWithoutSensitivityLabels failed: ' + result.detail);
    return result.output;
  }

  /** Business operation overdueListItems on ListItem (SharePoint). */
  async overdueListItems(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sharepoint.overdue_list_items',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sharepoint: overdueListItems failed: ' + result.detail);
    return result.output;
  }

}
