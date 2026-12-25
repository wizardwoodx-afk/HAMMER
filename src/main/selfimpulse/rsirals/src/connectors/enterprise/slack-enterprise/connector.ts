/**
 * Slack enterprise connector (org-grade): HTTP-based Events API inbound via
 * the core webhook model (signature-verified, challenge handshake, retry
 * dedupe, DLP scan on every event), org-level app distribution (single org
 * token surfaces admin APIs), Enterprise Grid workspace enumeration, admin
 * user/conversation listing, audit logs read, and channel posting with Block
 * Kit blocks. Tenant-stamped + policy-gated + audited (enterprise traits).
 */
import {
  ConnectorStateError,
  ConnectorValidationError,
  toConnectorError,
} from '../../core/errors/index.js';
import type {
  ChannelConnector,
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorHealth,
  ConnectorMetadata,
  EventSubscription,
  MessageHistoryPage,
  MessageTarget,
  ReactionInput,
} from '../../core/ports.js';
import type {
  ChannelInfo,
  NormalizedMessage,
  SendResult,
  SendMessageInput,
} from '../../core/schemas/message.js';
import { NormalizedMessageSchema } from '../../core/schemas/message.js';
import type { ConnectorEvent } from '../../core/schemas/events.js';
import { ConnectorSafetyBridge } from '../../core/safety-bridge/bridge.js';
import { ConnectionStateMachine } from '../../core/connection/state-machine.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { planChunks } from '../../core/message-mapping/chunking.js';
import { slackMrkdwnConverter } from '../../core/message-mapping/markdown.js';
import { FetchEnterpriseClient, type EnterpriseHttpClient } from '../client.js';
import { buildEnterpriseSafetyBridge, EnterpriseEventFanout, authorizeTenantAction } from '../safety.js';
import { extractEnterpriseSafetyPorts } from '../safety.js';
import { parseTenantContext, type TenantContext } from '../tenant.js';
import { SlackEnterpriseConfigSchema, type SlackEnterpriseConfig } from './schemas.js';
import { SlackEnterpriseApi, markdownToSlackBlocks, type SlackEnterprisePostInput } from './api.js';
import { SlackEventsReceiver, slackEnterpriseMessageEvent, type SlackEventDelivery } from './events.js';

/** Capabilities of the Slack enterprise connector. */
export function slackEnterpriseCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: false, // no Slack typing API — documented no-op
    threads: true,
    reactions: true,
    presence: false,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: true,
    mentionLookup: false,
    dataRecords: false,
    fileUpload: false,
    history: false, // org token scope is send/receive + admin; history off
    maxMessageLength,
    maxAttachments: 10,
    maxFileSizeBytes: 0,
  };
}

/** Metadata descriptor. */
export function slackEnterpriseMetadata(): ConnectorMetadata {
  return {
    platformId: 'slack-enterprise',
    displayName: 'Slack Enterprise Grid (org app)',
    description: 'Org-level app distribution: Events API + admin APIs + audit logs + block posting',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['bot-token'],
    features: ['events-api', 'grid-workspaces', 'admin-apis', 'audit-logs', 'dlp-scan', 'blocks'],
    docsUrl: 'https://api.slack.com/enterprise',
  };
}

/** Injection record. */
export interface SlackEnterpriseInjection {
  http?: EnterpriseHttpClient;
  clock?: () => number;
}

/**
 * SlackEnterpriseConnector — ChannelConnector over the org-level Slack app.
 * Inbound: SlackEventsReceiver.receive() (the HTTP surface hands deliveries
 * in). Outbound: chat.postMessage with blocks through the rate-aware client.
 */
export class SlackEnterpriseConnector implements ChannelConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = slackEnterpriseMetadata();

  readonly config: SlackEnterpriseConfig;
  readonly tenant: TenantContext;
  readonly api: SlackEnterpriseApi;
  readonly events: SlackEventsReceiver;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: () => number;
  private readonly outboundByTs = new Map<string, NormalizedMessage>();
  private selfUserId: string | null = null;

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = SlackEnterpriseConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid slack-enterprise connector config', 'slack', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = slackEnterpriseCapabilities(this.config.maxMessageLength);
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `slack-org:${this.config.orgId}`, workspaceId: this.config.orgId, dataResidency: 'global', policyProfile: 'standard', displayName: 'Slack Enterprise Grid org' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? Date.now;
    const rateModel = new RateLimitModel('slack', this.clock);
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'slack',
        endpoints: { default: this.config.apiBase },
        auth: ctx.auth,
        rateModel,
      });
    this.bridge = buildEnterpriseSafetyBridge({ platform: 'slack', config: ctx.config, tenant: this.tenant, endpoints: { default: this.config.apiBase }, now: this.clock });
    this.api = new SlackEnterpriseApi(http);
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'slack', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock() });
    this.events = new SlackEventsReceiver({
      signingSecret: this.config.signingSecret,
      verificationToken: this.config.verificationToken,
      dlpQuarantine: this.config.dlpQuarantine,
      retryDedupeMs: this.config.retryDedupeMs,
      bridge: this.bridge,
      piiScan: extractEnterpriseSafetyPorts(ctx.config['safety']).piiScan,
      now: this.clock,
    });
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.slack-enterprise.connect', params: { orgId: this.config.orgId } }, { traceId: this.id });
    try {
      const auth = await this.api.authTest(signal);
      this.selfUserId = auth.userId;
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'slack');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  async disconnect(reason = 'user-request'): Promise<void> {
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    const stats = this.events.stats();
    if (snap.state === 'connected') {
      const detail = `org ${this.config.orgId}; events ${stats.dispatched}/${stats.dispatched + stats.rejected} ok, ${stats.quarantined} quarantined`;
      return { status: stats.quarantined > 0 ? 'degraded' : 'healthy', detail, checkedAt: this.clock(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock() };
  }

  /* ---------------- outbound ---------------- */

  /** Post a message (mrkdwn conversion + Block Kit blocks on the first chunk). */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, {
      name: 'connector.slack-enterprise.sendMessage',
      params: { channelId: input.channelId, text: input.text.slice(0, 500), mentions: input.mentions.length },
    }, { traceId: this.id });
    const mrkdwn = slackMrkdwnConverter.fromMarkdown(input.text);
    const plan = planChunks(mrkdwn, 'slack', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const payload: SlackEnterprisePostInput = {
        channelId: input.channelId,
        text: chunk.text,
        threadTs: input.threadId,
        replyBroadcast: false,
        metadata: count === 1 ? input.clientTag : null,
        blocks: count === 1 ? markdownToSlackBlocks(chunk.text) : undefined,
      };
      const posted = await this.api.postMessage(payload, signal);
      const message = this.toOutboundEnvelope(input, posted.ts, chunk.text, count === 1 ? input.attachments : []);
      this.outboundByTs.set(posted.ts, message);
      last = message;
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /** chat.update: edit a sent message (unlimited window on Slack). */
  async editMessage(target: MessageTarget & { messageId: string }, text: string, signal?: AbortSignal): Promise<NormalizedMessage> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.slack-enterprise.update', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    await this.api
      .httpMessage({ method: 'POST', path: '/chat.update', body: { channel: target.channelId, ts: target.messageId, text: slackMrkdwnConverter.fromMarkdown(text) }, signal, bucket: 'slack:chat.update' })
      .then(() => undefined);
    const existing = this.outboundByTs.get(target.messageId);
    const base = existing ?? this.toOutboundEnvelope({ channelId: target.channelId, text, threadId: target.threadId ?? null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }, target.messageId, text, []);
    const edited: NormalizedMessage = { ...base, text, editedAt: this.clock() };
    this.outboundByTs.set(edited.id, edited);
    this.fanout.emit({ type: 'message.edited', messageId: edited.id, platform: 'slack', channelId: target.channelId, newText: text, editedAt: this.clock() });
    return edited;
  }

  /** chat.delete. */
  async deleteMessage(target: MessageTarget & { messageId: string }, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.slack-enterprise.delete', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    await this.api.httpMessage({ method: 'POST', path: '/chat.delete', body: { channel: target.channelId, ts: target.messageId }, signal, bucket: 'slack:chat.delete' }).then(() => undefined);
    this.fanout.emit({ type: 'message.deleted', messageId: target.messageId, platform: 'slack', channelId: target.channelId, threadId: target.threadId ?? null, deletedAt: this.clock() });
  }

  /** Typing — POLICY: no-op (capability false, documented). */
  async setTyping(): Promise<void> {
    return;
  }

  async addReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.slack-enterprise.addReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    await this.api.httpMessage({ method: 'POST', path: '/reactions.add', body: { channel: input.channelId, timestamp: input.messageId, name: slackReactionName(input.emoji) }, signal, bucket: 'slack:reactions.add' }).then(() => undefined);
    this.fanout.emit({ type: 'reaction.changed', platform: 'slack', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: this.selfUserId ?? 'self', added: true, at: this.clock() });
  }

  async removeReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.slack-enterprise.removeReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    await this.api.httpMessage({ method: 'POST', path: '/reactions.remove', body: { channel: input.channelId, timestamp: input.messageId, name: slackReactionName(input.emoji) }, signal, bucket: 'slack:reactions.remove' }).then(() => undefined);
    this.fanout.emit({ type: 'reaction.changed', platform: 'slack', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: this.selfUserId ?? 'self', added: false, at: this.clock() });
  }

  /* ---------------- enumeration + inbound ---------------- */

  /** Enumerate channels across the Grid org's workspaces. */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    const conversations = await this.api.listConversations(signal);
    return conversations.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.is_im ? 'dm' : 'channel',
      parentId: null,
      topic: c.topic?.value ?? null,
      memberCount: c.num_members,
      isPrivate: c.is_private,
      lastActiveAt: null,
    }));
  }

  async resolveMention(): Promise<null> {
    return null;
  }

  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  async fetchHistory(): Promise<MessageHistoryPage> {
    throw new ConnectorStateError('slack-enterprise connector does not support history (capability history=false)', 'slack', this.sm.current, 'connected');
  }

  async presence(): Promise<never[]> {
    throw new ConnectorStateError('slack-enterprise connector does not support presence', 'slack', this.sm.current, 'connected');
  }

  updateDeliveryStatus(channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundByTs.get(messageId);
    if (existing === undefined) return;
    this.outboundByTs.set(messageId, { ...existing, delivery: { status, at: at ?? this.clock(), error: null } });
  }

  /* ---------------- Events API surface ---------------- */

  /**
   * Handle one Events API HTTP delivery (the webhook server calls this):
   * signature verification + challenge handshake + DLP scan + dispatch.
   */
  async handleDelivery(delivery: SlackEventDelivery): Promise<{ kind: 'challenge' | 'event' | 'dropped'; challenge?: string; reason?: string; quarantined?: boolean }> {
    this.sm.requireState('connected', 'degraded');
    return this.events.receive(delivery, async (callback, text) => {
      const event = slackEnterpriseMessageEvent(callback, text, this.clock());
      if (event.type !== 'message.received') return;
      const result = await this.bridge.processInbound(event.message, { traceId: `slack-evt-${callback.event_id}` });
      this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock() });
    });
  }

  /** Grid workspaces (admin API). */
  async listGridWorkspaces(signal?: AbortSignal): Promise<Array<{ id: string; name: string; emailDomain: string | null }>> {
    this.sm.requireState('connected', 'degraded');
    const teams = await this.api.listGridWorkspaces(signal);
    return teams.map((t) => ({ id: t.id, name: t.name, emailDomain: t.email_domain }));
  }

  /** Org users (admin API). */
  async listOrgUsers(opts: { teamId?: string; limit?: number; signal?: AbortSignal } = {}) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listOrgUsers(opts);
  }

  /** Audit logs read (org audit trail surfaced into the agent layer). */
  async readAuditLogs(opts: { limit?: number; cursor?: string | null; latest?: number | null; action?: string | null; signal?: AbortSignal } = {}) {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.slack-enterprise.audit.read', params: { limit: opts.limit ?? 100 } }, { traceId: this.id });
    return this.api.readAuditLogs(opts);
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  private toOutboundEnvelope(input: SendMessageInput, ts: string, text: string, attachments: SendMessageInput['attachments']): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id: ts,
      platform: 'slack',
      channelId: input.channelId,
      channelType: input.threadId !== null ? 'thread' : 'channel',
      threadId: input.threadId,
      parentId: input.parentId,
      author: { platformUserId: this.selfUserId ?? 'SELF', username: 'self', displayName: null, isBot: true, isSelf: true },
      text,
      blocks: [],
      attachments,
      mentions: input.mentions,
      reactions: [],
      createdAt: tsToMs(ts),
      editedAt: null,
      deletedAt: null,
      delivery: { status: 'sent', at: this.clock(), error: null },
      language: null,
      pinned: false,
      silent: input.silent,
      raw: null,
    });
  }
}

/** Slack ts (unix seconds.micros) → epoch ms. */
function tsToMs(ts: string): number {
  const n = Number(ts);
  return Number.isFinite(n) ? Math.round(n * 1000) : 0;
}

/** Emoji → Slack reaction name (strip skin tones + colons). */
function slackReactionName(emoji: string): string {
  const stripped = emoji.replaceAll(':', '').trim().toLowerCase();
  // map common unicode emoji onto Slack names; unknown → passthrough
  const map: Record<string, string> = { '👍': 'thumbsup', '👎': 'thumbsdown', '❤️': 'heart', '😀': 'smiley', '🎉': 'tada', '👀': 'eyes' };
  return map[emoji] ?? stripped;
}

/** Extract the injection record from config. */
export function extractInjection(config: Record<string, unknown>): SlackEnterpriseInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: SlackEnterpriseInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  if (typeof rec['clock'] === 'function') out.clock = rec['clock'] as () => number;
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const slackEnterpriseConnectorFactory = (ctx: ConnectorContext): SlackEnterpriseConnector => new SlackEnterpriseConnector(ctx);
