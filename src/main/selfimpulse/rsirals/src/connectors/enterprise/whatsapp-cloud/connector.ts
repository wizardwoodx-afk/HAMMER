/**
 * WhatsApp Business Platform connector (enterprise, Cloud API): phone-number
 * + WABA management, message templates (list/submit/send with components),
 * strict 24h customer-service window enforcement (free-form vs template
 * routing), signed status webhooks (sent/delivered/read/failed with error
 * codes), media upload/download, and pricing-category-aware business metrics.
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
import type { DeliveryStatus } from '../../core/schemas/message.js';
import { ConnectorSafetyBridge } from '../../core/safety-bridge/bridge.js';
import { ConnectionStateMachine } from '../../core/connection/state-machine.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { planChunks } from '../../core/message-mapping/chunking.js';
import { FetchEnterpriseClient, type EnterpriseHttpClient } from '../client.js';
import { buildEnterpriseSafetyBridge, EnterpriseEventFanout, authorizeTenantAction } from '../safety.js';
import { parseTenantContext, type TenantContext } from '../tenant.js';
import { WhatsAppCloudConfigSchema, whatsappErrorLabel, type WhatsAppCloudConfig, type WhatsAppStatus } from './schemas.js';
import { WhatsAppCloudApi } from './api.js';
import type { WhatsAppInboundMessage } from './schemas.js';
import { CustomerServiceWindow } from './window.js';

/** Capabilities of the WhatsApp Cloud connector. */
export function whatsappCloudCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: false, // no typing API on Cloud API — documented no-op
    threads: false,
    reactions: true, // inbound reactions map; outbound via interactive is limited
    presence: false,
    channelEnumeration: false, // no conversation list on Cloud API
    editMessages: false,
    deleteMessages: true, // deletes-for-everyone within the hour (Cloud API)
    mentionLookup: false,
    dataRecords: false,
    fileUpload: true, // media upload
    history: false,
    maxMessageLength,
    maxAttachments: 1,
    maxFileSizeBytes: 100 * 1024 * 1024,
  };
}

/** Metadata descriptor. */
export function whatsappCloudMetadata(): ConnectorMetadata {
  return {
    platformId: 'whatsapp-cloud',
    displayName: 'WhatsApp Business Platform (Cloud API)',
    description: 'Cloud API connector: 24h window enforcement, templates, signed status webhooks, media, pricing-aware metrics',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['bot-token'],
    features: ['24h-window', 'templates', 'status-webhooks', 'media', 'pricing', 'waba'],
    docsUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api',
  };
}

/** Business metrics aggregated from sends + status webhooks. */
export interface WhatsAppBusinessMetrics {
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  /** Failures grouped by Cloud API error code. */
  failuresByCode: Record<string, number>;
  /** Sends per pricing category (utility/marketing/authentication). */
  sendsByPricingCategory: Record<string, number>;
  windowOpenConversations: number;
}

/** Injection record. */
export interface WhatsAppCloudInjection {
  http?: EnterpriseHttpClient;
  clock?: () => number;
}

/**
 * WhatsAppCloudConnector — ChannelConnector over the Cloud API. Outbound:
 * sendMessage enforces the 24h window (free-form inside, template fallback
 * outside, hard block when configured). Inbound: handleWebhook verifies the
 * X-Hub-Signature-256 HMAC, parses messages + statuses, feeds the window
 * tracker, and updates outbound delivery from statuses.
 */
export class WhatsAppCloudConnector implements ChannelConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = whatsappCloudMetadata();

  readonly config: WhatsAppCloudConfig;
  readonly tenant: TenantContext;
  readonly api: WhatsAppCloudApi;
  readonly serviceWindow: CustomerServiceWindow;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: () => number;
  private readonly outboundById = new Map<string, { message: NormalizedMessage; waId: string; pricingCategory: string | null }>();
  private readonly metrics: WhatsAppBusinessMetrics = { sent: 0, delivered: 0, read: 0, failed: 0, failuresByCode: {}, sendsByPricingCategory: {}, windowOpenConversations: 0 };

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = WhatsAppCloudConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid whatsapp-cloud connector config', 'whatsapp-cloud', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = whatsappCloudCapabilities(this.config.maxMessageLength);
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `waba:${this.config.wabaId}`, workspaceId: this.config.wabaId, dataResidency: 'global', policyProfile: 'standard', displayName: 'WhatsApp Business Account' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? Date.now;
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'whatsapp-cloud',
        endpoints: { default: this.config.apiBase },
        auth: ctx.auth,
        rateModel: new RateLimitModel('whatsapp', this.clock),
      });
    this.api = new WhatsAppCloudApi({
      http,
      phoneNumberId: this.config.phoneNumberId,
      wabaId: this.config.wabaId,
      apiVersion: this.config.apiVersion,
      appSecret: this.config.appSecret,
      verifyToken: this.config.verifyToken,
    });
    this.serviceWindow = new CustomerServiceWindow({
      windowMs: this.config.serviceWindowMs,
      blockOutsideWindow: this.config.blockOutsideWindow,
      now: this.clock,
    });
    this.bridge = buildEnterpriseSafetyBridge({ platform: 'whatsapp-cloud', config: ctx.config, tenant: this.tenant, endpoints: { default: this.config.apiBase }, now: this.clock });
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'whatsapp-cloud', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock() });
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.whatsapp-cloud.connect', params: { wabaId: this.config.wabaId, phoneNumberId: this.config.phoneNumberId } }, { traceId: this.id });
    try {
      // phone numbers read doubles as the liveness probe + config check
      await this.api.listPhoneNumbers(signal);
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'whatsapp-cloud');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  async disconnect(reason = 'user-request'): Promise<void> {
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      this.metrics.windowOpenConversations = this.countOpenWindows();
      const detail = `waba ${this.config.wabaId}; ${this.metrics.sent}/${this.metrics.delivered} sent/delivered, ${this.metrics.failed} failed, ${this.metrics.windowOpenConversations} open windows`;
      return { status: this.metrics.failed > 0 ? 'degraded' : 'healthy', detail, checkedAt: this.clock(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock() };
  }

  /* ---------------- outbound (window-enforced) ---------------- */

  /**
   * Send a message with 24h window enforcement:
   * - window open → free-form text,
   * - window closed → template mode: `template` field in input.fields? Use
   *   sendTemplateMessage for explicit sends; here the fallback template is
   *   required and used, or the send is rejected,
   * - blocked (config) → ConnectorValidationError.
   */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, {
      name: 'connector.whatsapp-cloud.sendMessage',
      params: { to: input.channelId, text: input.text.slice(0, 500) },
    }, { traceId: this.id });
    const to = input.channelId;
    const route = this.serviceWindow.route(to);
    if (route.mode === 'blocked') {
      throw new ConnectorValidationError(`whatsapp send to ${to} blocked: ${route.reason} (24h window closed)`, 'whatsapp-cloud', [
        { path: 'window', message: route.reason },
      ]);
    }
    if (route.mode === 'template') {
      // free-form text is NOT deliverable here — reject with an actionable error
      throw new ConnectorValidationError(
        `whatsapp free-form message to ${to} rejected: ${route.reason} — use sendTemplateMessage with an approved template`,
        'whatsapp-cloud',
        [{ path: 'window', message: route.reason }],
      );
    }
    const plan = planChunks(input.text, 'whatsapp-cloud', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const response = await this.api.sendText(to, chunk.text, { signal });
      const message = this.toOutboundEnvelope(input, response.messages[0]!.id, chunk.text, count === 1 ? input.attachments : []);
      this.outboundById.set(message.id, { message, waId: to, pricingCategory: null });
      this.metrics.sent++;
      this.serviceWindow.recordOutbound(to, 'free-form');
      last = message;
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /** Explicit template send (allowed outside the window). */
  async sendTemplateMessage(
    to: string,
    template: { name: string; language?: string; components?: Array<Record<string, unknown>>; pricingCategory?: string | null },
    signal?: AbortSignal,
  ): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, {
      name: 'connector.whatsapp-cloud.sendTemplate',
      params: { to, template: template.name, pricingCategory: template.pricingCategory ?? null },
    }, { traceId: this.id });
    const response = await this.api.sendTemplate(
      to,
      { name: template.name, language: template.language ?? this.config.defaultTemplateLanguage, components: template.components },
      { signal },
    );
    const id = response.messages[0]!.id;
    const message = this.toOutboundEnvelope(
      { channelId: to, text: `[template:${template.name}]`, threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null },
      id,
      `[template:${template.name}]`,
      [],
    );
    this.outboundById.set(id, { message, waId: to, pricingCategory: template.pricingCategory ?? null });
    if (template.pricingCategory !== null && template.pricingCategory !== undefined) {
      this.metrics.sendsByPricingCategory[template.pricingCategory] = (this.metrics.sendsByPricingCategory[template.pricingCategory] ?? 0) + 1;
    }
    this.metrics.sent++;
    this.serviceWindow.recordOutbound(to, 'template');
    this.fanout.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    return { messageId: id, message, chunked: false, chunkCount: 1 };
  }

  async editMessage(): Promise<NormalizedMessage> {
    throw new ConnectorStateError('whatsapp-cloud cannot edit messages', 'whatsapp-cloud', this.sm.current, 'connected');
  }

  /** Delete-for-everyone (Cloud API, within the platform window). */
  async deleteMessage(target: MessageTarget & { messageId: string }, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.whatsapp-cloud.deleteMessage', params: { messageId: target.messageId } }, { traceId: this.id });
    await this.api.rawCall({ method: 'DELETE', path: `/${this.config.apiVersion}/${encodeURIComponent(target.messageId)}`, signal, bucket: 'whatsapp:delete' });
    this.fanout.emit({ type: 'message.deleted', messageId: target.messageId, platform: 'whatsapp-cloud', channelId: target.channelId, threadId: null, deletedAt: this.clock() });
  }

  /** Typing — POLICY: no-op (no Cloud API typing surface). */
  async setTyping(): Promise<void> {
    return;
  }

  async addReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.whatsapp-cloud.addReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    await this.api.sendInteractive(input.channelId, { type: 'reaction', reaction: { message_id: input.messageId, emoji: input.emoji } }, { signal }).then(() => undefined);
  }

  async removeReaction(): Promise<void> {
    throw new ConnectorStateError('whatsapp-cloud cannot remove reactions', 'whatsapp-cloud', this.sm.current, 'connected');
  }

  /* ---------------- enumeration + inbound ---------------- */

  async listChannels(): Promise<ChannelInfo[]> {
    throw new ConnectorStateError('whatsapp-cloud has no conversation enumeration (capability channelEnumeration=false)', 'whatsapp-cloud', this.sm.current, 'connected');
  }

  async resolveMention(): Promise<null> {
    return null;
  }

  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  async fetchHistory(): Promise<MessageHistoryPage> {
    throw new ConnectorStateError('whatsapp-cloud has no server history (capability history=false)', 'whatsapp-cloud', this.sm.current, 'connected');
  }

  async presence(): Promise<never[]> {
    throw new ConnectorStateError('whatsapp-cloud does not support presence', 'whatsapp-cloud', this.sm.current, 'connected');
  }

  updateDeliveryStatus(channelId: string, messageId: string, status: DeliveryStatus, at?: number): void {
    const existing = this.outboundById.get(messageId);
    if (existing === undefined) return;
    const updated: NormalizedMessage = { ...existing.message, delivery: { status, at: at ?? this.clock(), error: null } };
    this.outboundById.set(messageId, { ...existing, message: updated });
  }

  /* ---------------- webhooks ---------------- */

  /** GET verification handshake (hub.challenge echo). */
  handleVerification(query: Readonly<Record<string, string>>): { status: number; body: string } {
    return this.api.handleVerification(query);
  }

  /**
   * POST webhook: verify the X-Hub-Signature-256 HMAC over the raw body,
   * parse messages (→ window opens + message.received via the bridge) and
   * statuses (→ delivery updates + metrics + failure audit).
   */
  async handleWebhook(rawBody: string, signature: string): Promise<{ ok: boolean; reason?: string; messages: NormalizedMessage[] }> {
    this.sm.requireState('connected', 'degraded');
    const verify = this.api.verifyWebhook(rawBody, signature);
    if (!verify.ok) {
      await this.bridge.recordLifecycle('connect', { webhookRejected: verify.reason }, this.id);
      return { ok: false, reason: verify.reason, messages: [] };
    }
    const parsed = this.api.parseWebhook(JSON.parse(rawBody) as unknown);
    const out: NormalizedMessage[] = [];
    for (const inbound of parsed.messages) {
      // every inbound opens/refreshes the 24h customer service window
      this.serviceWindow.recordInbound(inbound.message.from, this.clock());
      const message = inboundToNormalized(inbound.contact.waId, inbound.contact.name, inbound.message, this.clock());
      const result = await this.bridge.processInbound(message, { traceId: `whatsapp-in-${inbound.message.id}` });
      this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock() });
      out.push(result.message);
    }
    for (const status of parsed.statuses) {
      this.applyStatus(status);
    }
    return { ok: true, messages: out };
  }

  /** Apply a status webhook: delivery update + metrics + failure audit. */
  private applyStatus(status: WhatsAppStatus): void {
    const entry = this.outboundById.get(status.id);
    const deliveryStatus: DeliveryStatus =
      status.status === 'delivered' ? 'delivered' : status.status === 'read' ? 'read' : status.status === 'failed' ? 'failed' : 'sent';
    if (entry !== undefined) {
      const error = status.errors.length > 0 ? `${status.errors[0]!.code}: ${whatsappErrorLabel(status.errors[0]!.code)}` : null;
      const updated: NormalizedMessage = { ...entry.message, delivery: { status: deliveryStatus, at: Number(status.timestamp) * 1000 || this.clock(), error } };
      this.outboundById.set(status.id, { ...entry, message: updated });
    }
    if (deliveryStatus === 'sent') this.metrics.sent++;
    else if (deliveryStatus === 'delivered') this.metrics.delivered++;
    else if (deliveryStatus === 'read') this.metrics.read++;
    else if (deliveryStatus === 'failed') {
      this.metrics.failed++;
      for (const error of status.errors) {
        this.metrics.failuresByCode[String(error.code)] = (this.metrics.failuresByCode[String(error.code)] ?? 0) + 1;
      }
    }
    if (status.pricing?.category !== null && status.pricing?.category !== undefined) {
      this.metrics.sendsByPricingCategory[status.pricing.category] = (this.metrics.sendsByPricingCategory[status.pricing.category] ?? 0) + 1;
    }
  }

  /** Business metrics snapshot (sent/delivered/read/failed + pricing). */
  businessMetrics(): WhatsAppBusinessMetrics {
    return { ...this.metrics, failuresByCode: { ...this.metrics.failuresByCode }, sendsByPricingCategory: { ...this.metrics.sendsByPricingCategory }, windowOpenConversations: this.countOpenWindows() };
  }

  private countOpenWindows(): number {
    let open = 0;
    for (const waId of this.windowIds()) {
      if (this.serviceWindow.isWindowOpen(waId)) open++;
    }
    return open;
  }

  private windowIds(): string[] {
    return [...new Set([...this.outboundById.values()].map((v) => v.waId))];
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  private toOutboundEnvelope(input: SendMessageInput, id: string, text: string, attachments: SendMessageInput['attachments']): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id,
      platform: 'whatsapp-cloud',
      channelId: input.channelId,
      channelType: 'dm',
      threadId: null,
      parentId: null,
      author: { platformUserId: this.config.phoneNumberId, username: 'whatsapp-business', displayName: null, isBot: true, isSelf: true },
      text,
      blocks: [],
      attachments,
      mentions: input.mentions,
      reactions: [],
      createdAt: this.clock(),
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

/** Inbound message → NormalizedMessage (WhatsApp dialect → markdown). */
export function inboundToNormalized(waId: string, name: string | null, message: WhatsAppInboundMessage, now: number): NormalizedMessage {
  let text = message.text?.body ?? '';
  if (message.type === 'reaction' && message.reaction !== null) text = `[reacted ${message.reaction.emoji}]`;
  if (message.type === 'image' && message.image !== null) text = message.image.caption ?? '[image]';
  if (message.type === 'document' && message.document !== null) text = `[document: ${message.document.filename ?? ''}]`;
  const attachments: NormalizedMessage['attachments'] = [];
  if (message.image !== null) {
    attachments.push({ id: message.image.id, filename: message.image.id, mimeType: message.image.mime_type, kind: 'image', sizeBytes: 0, url: null, uploadRef: null, width: null, height: null, durationMs: null, thumbnailUrl: null, title: message.image.caption, description: null });
  } else if (message.document !== null) {
    attachments.push({ id: message.document.id, filename: message.document.filename ?? message.document.id, mimeType: message.document.mime_type, kind: 'file', sizeBytes: 0, url: null, uploadRef: null, width: null, height: null, durationMs: null, thumbnailUrl: null, title: message.document.filename, description: null });
  } else if (message.audio !== null) {
    attachments.push({ id: message.audio.id, filename: message.audio.id, mimeType: message.audio.mime_type, kind: 'audio', sizeBytes: 0, url: null, uploadRef: null, width: null, height: null, durationMs: null, thumbnailUrl: null, title: null, description: null });
  } else if (message.video !== null) {
    attachments.push({ id: message.video.id, filename: message.video.id, mimeType: message.video.mime_type, kind: 'video', sizeBytes: 0, url: null, uploadRef: null, width: null, height: null, durationMs: null, thumbnailUrl: null, title: null, description: null });
  }
  return NormalizedMessageSchema.parse({
    id: message.id,
    platform: 'whatsapp-cloud',
    channelId: waId,
    channelType: 'dm',
    threadId: null,
    parentId: null,
    author: { platformUserId: waId, username: name ?? waId, displayName: name, isBot: false, isSelf: false },
    text,
    blocks: [],
    attachments,
    mentions: [],
    reactions: [],
    createdAt: Number(message.timestamp) * 1000 || now,
    editedAt: null,
    deletedAt: null,
    delivery: { status: 'sent', at: null, error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: null,
  });
}

/** Extract the injection record from config. */
export function extractInjection(config: Record<string, unknown>): WhatsAppCloudInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: WhatsAppCloudInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  if (typeof rec['clock'] === 'function') out.clock = rec['clock'] as () => number;
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const whatsappCloudConnectorFactory = (ctx: ConnectorContext): WhatsAppCloudConnector => new WhatsAppCloudConnector(ctx);
