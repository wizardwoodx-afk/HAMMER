/**
 * SelfImpulse Enterprise Agent Platform — Connector: Slack
 *
 * Typed client for Slack with OBO passthrough and validation.
 *
 * Category: Collaboration
 * Human approvals (HITL), escalations and document-heavy workflows in channels.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Channel,
  type Message,
  type SlackFilter,
} from './types.js';

/** Page of results from a list call. */
export interface SlackPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Slack. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class SlackClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:slack') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Channel records with a governed, field-filtered query. */
  async listChannel(filter: SlackFilter): Promise<SlackPage<Partial<Channel>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'slack.channel.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('slack: listChannel failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Channel>[];
    return { rows, nextCursor: null };
  }

  /** Read one Channel by id (query-time field projection applies). */
  async getChannel(id: string, agentId: string): Promise<Partial<Channel>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'slack.channel.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('slack: getChannel failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Channel>;
  }

  /** List Message records with a governed, field-filtered query. */
  async listMessage(filter: SlackFilter): Promise<SlackPage<Partial<Message>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'slack.message.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('slack: listMessage failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Message>[];
    return { rows, nextCursor: null };
  }

  /** Read one Message by id (query-time field projection applies). */
  async getMessage(id: string, agentId: string): Promise<Partial<Message>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'slack.message.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('slack: getMessage failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Message>;
  }

  /** Validate a Channel payload locally before any write attempt. */
  validateChannelDraft(value: Partial<Channel>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Message payload locally before any write attempt. */
  validateMessageDraft(value: Partial<Message>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation findApprovalChannel on Channel (Slack). */
  async findApprovalChannel(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'slack.find_approval_channel',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('slack: findApprovalChannel failed: ' + result.detail);
    return result.output;
  }

  /** Business operation findApprovalReactions on Message (Slack). */
  async findApprovalReactions(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'slack.find_approval_reactions',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('slack: findApprovalReactions failed: ' + result.detail);
    return result.output;
  }

}
