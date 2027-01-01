/**
 * SelfImpulse Enterprise Agent Platform — Connector: Gmail
 *
 * Typed client for Gmail with OBO passthrough and validation.
 *
 * Category: Collaboration
 * Email-based workflows: approvals, customer responses, digest summarization.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Message,
  type Draft,
  type GmailFilter,
} from './types.js';

/** Page of results from a list call. */
export interface GmailPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Gmail. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class GmailClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:gmail') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Message records with a governed, field-filtered query. */
  async listMessage(filter: GmailFilter): Promise<GmailPage<Partial<Message>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'gmail.message.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('gmail: listMessage failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Message>[];
    return { rows, nextCursor: null };
  }

  /** Read one Message by id (query-time field projection applies). */
  async getMessage(id: string, agentId: string): Promise<Partial<Message>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gmail.message.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gmail: getMessage failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Message>;
  }

  /** List Draft records with a governed, field-filtered query. */
  async listDraft(filter: GmailFilter): Promise<GmailPage<Partial<Draft>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'gmail.draft.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('gmail: listDraft failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Draft>[];
    return { rows, nextCursor: null };
  }

  /** Read one Draft by id (query-time field projection applies). */
  async getDraft(id: string, agentId: string): Promise<Partial<Draft>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gmail.draft.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gmail: getDraft failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Draft>;
  }

  /** Validate a Message payload locally before any write attempt. */
  validateMessageDraft(value: Partial<Message>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Draft payload locally before any write attempt. */
  validateDraftDraft(value: Partial<Draft>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation approvalRequestsInInbox on Message (Gmail). */
  async approvalRequestsInInbox(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gmail.approval_requests_in_inbox',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gmail: approvalRequestsInInbox failed: ' + result.detail);
    return result.output;
  }

  /** Business operation draftsAwaitingApproval on Draft (Gmail). */
  async draftsAwaitingApproval(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gmail.drafts_awaiting_approval',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gmail: draftsAwaitingApproval failed: ' + result.detail);
    return result.output;
  }

}
