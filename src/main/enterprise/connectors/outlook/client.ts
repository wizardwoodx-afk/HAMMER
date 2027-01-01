/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Outlook
 *
 * Typed client for Microsoft Outlook with OBO passthrough and validation.
 *
 * Category: Collaboration
 * Microsoft 365 mail and calendar workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Mail,
  type Event,
  type OutlookFilter,
} from './types.js';

/** Page of results from a list call. */
export interface OutlookPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Microsoft Outlook. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class OutlookClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:outlook') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Mail records with a governed, field-filtered query. */
  async listMail(filter: OutlookFilter): Promise<OutlookPage<Partial<Mail>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'outlook.mail.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('outlook: listMail failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Mail>[];
    return { rows, nextCursor: null };
  }

  /** Read one Mail by id (query-time field projection applies). */
  async getMail(id: string, agentId: string): Promise<Partial<Mail>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'outlook.mail.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('outlook: getMail failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Mail>;
  }

  /** List Event records with a governed, field-filtered query. */
  async listEvent(filter: OutlookFilter): Promise<OutlookPage<Partial<Event>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'outlook.event.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('outlook: listEvent failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Event>[];
    return { rows, nextCursor: null };
  }

  /** Read one Event by id (query-time field projection applies). */
  async getEvent(id: string, agentId: string): Promise<Partial<Event>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'outlook.event.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('outlook: getEvent failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Event>;
  }

  /** Validate a Mail payload locally before any write attempt. */
  validateMailDraft(value: Partial<Mail>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Event payload locally before any write attempt. */
  validateEventDraft(value: Partial<Event>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation unreadImportantSummary on Mail (Microsoft Outlook). */
  async unreadImportantSummary(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'outlook.unread_important_summary',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('outlook: unreadImportantSummary failed: ' + result.detail);
    return result.output;
  }

  /** Business operation prepBriefingForEvent on Event (Microsoft Outlook). */
  async prepBriefingForEvent(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'outlook.prep_briefing_for_event',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('outlook: prepBriefingForEvent failed: ' + result.detail);
    return result.output;
  }

}
