/**
 * Microsoft Teams operations (enterprise msgraph): team/channel/chat
 * enumeration, channel + chat message send (app-only policy: resource-specific
 * consent required for chat sends; delegated when configured), and the
 * change-notification receive path — subscription lifecycle, webhook
 * validation handshake, notification parsing and message fetch-back.
 */
import type { GraphApiClient } from './graph-client.js';
import type { ConnectorEvent, ConnectorSafetyBridge } from '../../core/index.js';
import type { NormalizedMessage } from '../../core/schemas/message.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { GraphNotificationBatchSchema, parseGraphPayload } from './schemas.js';
import type { GraphNotificationItem, GraphSubscription } from './schemas.js';
import { graphChatMessageToNormalized } from './mapper.js';
import { verifyClientState, type TenantContext } from '../tenant.js';
import { clientStateFor } from '../tenant.js';

/** Options for the Teams operations layer. */
export interface TeamsOpsOptions {
  graph: GraphApiClient;
  bridge: ConnectorSafetyBridge;
  tenant: TenantContext;
  webhookSecret: string;
  notificationUrl: string | null;
  subscriptionTtlMinutes: number;
  selfUserId: string | null;
}

/**
 * TeamsOps — send + receive for Teams. Inbound runs through the safety
 * bridge (PII scan + audit + event publish) with the tenant stamp; outbound
 * sends are gated by the connector (see connector.ts).
 */
export class TeamsOps {
  private readonly graph: GraphApiClient;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly tenant: TenantContext;
  private readonly opts: TeamsOpsOptions;
  private readonly subscriptions = new Map<string, { resource: string; id: string; expiresAtMs: number }>();
  private readonly seenNotificationIds = new Set<string>();

  constructor(opts: TeamsOpsOptions) {
    this.graph = opts.graph;
    this.bridge = opts.bridge;
    this.tenant = opts.tenant;
    this.opts = opts;
  }

  /* ---------------- enumeration ---------------- */

  /** List teams the app is installed in (joinedTeams for a delegated user). */
  async listTeams(signal?: AbortSignal): Promise<Array<{ id: string; displayName: string; isArchived: boolean }>> {
    const raw = await this.graph.get<{ value: Array<{ id: string; displayName: string; isArchived: boolean | null }> }>('/teams', { signal });
    return (raw.value ?? []).map((t) => ({ id: t.id, displayName: t.displayName, isArchived: t.isArchived ?? false }));
  }

  /** List channels of a team. */
  async listChannels(teamId: string, signal?: AbortSignal): Promise<Array<{ id: string; displayName: string; membershipType: string; description: string | null }>> {
    const raw = await this.graph.get<{ value: Array<{ id: string; displayName: string; membershipType: string; description: string | null }> }>(
      `/teams/${encodeURIComponent(teamId)}/channels`,
      { signal },
    );
    return raw.value ?? [];
  }

  /** List chats (1:1/group) visible to the app (requires RSC per chat). */
  async listChats(signal?: AbortSignal): Promise<Array<{ id: string; topic: string | null; chatType: string }>> {
    const raw = await this.graph.get<{ value: Array<{ id: string; topic: string | null; chatType: string }> }>('/chats', { signal });
    return raw.value ?? [];
  }

  /* ---------------- outbound ---------------- */

  /** Send a channel message (POST /teams/{tid}/channels/{cid}/messages). */
  async sendChannelMessage(teamId: string, channelId: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<NormalizedMessage> {
    const raw = await this.graph.post<unknown>(`/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages`, payload, { signal });
    return graphChatMessageToNormalized(raw, this.opts.selfUserId);
  }

  /** Send a chat message (POST /chats/{id}/messages). */
  async sendChatMessage(chatId: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<NormalizedMessage> {
    const raw = await this.graph.post<unknown>(`/chats/${encodeURIComponent(chatId)}/messages`, payload, { signal });
    return graphChatMessageToNormalized(raw, this.opts.selfUserId);
  }

  /** Fetch one message by id (notification fetch-back + history). */
  async fetchMessage(input: { teamId?: string; channelId?: string; chatId?: string; messageId: string }, signal?: AbortSignal): Promise<NormalizedMessage> {
    const path =
      input.chatId !== undefined
        ? `/chats/${encodeURIComponent(input.chatId)}/messages/${encodeURIComponent(input.messageId)}`
        : `/teams/${encodeURIComponent(input.teamId ?? '')}/channels/${encodeURIComponent(input.channelId ?? '')}/messages/${encodeURIComponent(input.messageId)}`;
    const raw = await this.graph.get<unknown>(path, { signal });
    return graphChatMessageToNormalized(raw, this.opts.selfUserId);
  }

  /** Fetch recent channel messages (history surface). */
  async fetchChannelHistory(teamId: string, channelId: string, opts: { top?: number } = {}, signal?: AbortSignal): Promise<NormalizedMessage[]> {
    const raw = await this.graph.get<{ value: unknown[] }>(`/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages`, {
      query: { $top: opts.top ?? 50 },
      signal,
    });
    return (raw.value ?? []).map((m) => graphChatMessageToNormalized(m, this.opts.selfUserId));
  }

  /* ---------------- change notifications (receive) ---------------- */

  /**
   * Subscribe a channel's messages for change notifications. The webhook
   * validation handshake happens when Graph first POSTs to notificationUrl
   * (handleValidationRequest on the HTTP surface; tests drive it directly).
   */
  async subscribeChannelMessages(teamId: string, channelId: string, signal?: AbortSignal): Promise<GraphSubscription> {
    const resource = `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages`;
    return this.subscribeResource(resource, signal);
  }

  /** Subscribe a chat's messages. */
  async subscribeChatMessages(chatId: string, signal?: AbortSignal): Promise<GraphSubscription> {
    return this.subscribeResource(`/chats/${encodeURIComponent(chatId)}/messages`, signal);
  }

  /** Create + track one subscription resource. */
  private async subscribeResource(resource: string, signal?: AbortSignal): Promise<GraphSubscription> {
    if (this.opts.notificationUrl === null) {
      throw new ConnectorValidationError('msgraph webhook receive requires notificationUrl in config', 'msgraph', [
        { path: 'notificationUrl', message: 'missing' },
      ]);
    }
    const sub = await this.graph.createSubscription({
      resource,
      notificationUrl: this.opts.notificationUrl,
      clientState: clientStateFor(this.tenant, this.opts.webhookSecret),
      ttlMinutes: this.opts.subscriptionTtlMinutes,
    });
    this.subscriptions.set(sub.id, { resource, id: sub.id, expiresAtMs: Date.parse(sub.expirationDateTime) });
    this.seenNotificationIds.clear();
    return sub;
  }

  /** Renew subscriptions close to expiry (clock in ms). */
  async renewExpiring(nowMs: number, thresholdMinutes: number): Promise<string[]> {
    const renewed: string[] = [];
    for (const sub of this.subscriptions.values()) {
      if (sub.expiresAtMs - nowMs < thresholdMinutes * 60_000) {
        const updated = await this.graph.renewSubscription(sub.id, this.opts.subscriptionTtlMinutes);
        sub.expiresAtMs = Date.parse(updated.expirationDateTime);
        renewed.push(sub.id);
      }
    }
    return renewed;
  }

  /** Drop all subscriptions (disconnect path). */
  async unsubscribeAll(): Promise<void> {
    for (const sub of this.subscriptions.values()) {
      try {
        await this.graph.deleteSubscription(sub.id);
      } catch {
        // best-effort teardown: Graph GCs expired subscriptions anyway
      }
    }
    this.subscriptions.clear();
  }

  /** Active subscription ids (diagnostics). */
  get activeSubscriptions(): string[] {
    return [...this.subscriptions.keys()];
  }

  /**
   * Process an inbound webhook body: verify every notification's clientState
   * (tenant-scoped), dedupe by subscription+resource id, fetch the full
   * message, and run it through the safety bridge inbound pipeline.
   * Returns the normalized messages (already published + audited).
   */
  async processWebhookBody(body: unknown): Promise<NormalizedMessage[]> {
    const batch = parseGraphPayload(GraphNotificationBatchSchema, body, 'notification batch');
    const expectedState = clientStateFor(this.tenant, this.opts.webhookSecret);
    const out: NormalizedMessage[] = [];
    for (const notification of batch.value as GraphNotificationItem[]) {
      if (!verifyClientState(expectedState, notification.clientState)) {
        throw new ConnectorValidationError('msgraph notification clientState mismatch', 'msgraph', [
          { path: 'clientState', message: 'mismatch (cross-tenant replay?)' },
        ]);
      }
      const dedupeKey = `${notification.subscriptionId}:${notification.resourceData.id ?? ''}:${notification.sequenceNumber ?? ''}`;
      if (this.seenNotificationIds.has(dedupeKey)) continue;
      this.seenNotificationIds.add(dedupeKey);
      if (notification.changeType === 'deleted') continue; // tombstones fetched via delta
      const message = await this.fetchMessageByResource(notification.resource, notification.resourceData.id);
      if (message === null) continue;
      await this.bridge.processInbound(message, { traceId: `msgraph-sub-${notification.subscriptionId}` });
      out.push(message);
    }
    return out;
  }

  /** Fetch the full message behind a notification resource path. */
  private async fetchMessageByResource(resource: string, messageId: string | null): Promise<NormalizedMessage | null> {
    if (messageId === null) return null;
    // resource: /teams/{t}/channels/{c}/messages or /chats/{id}/messages
    const chatMatch = /^\/chats\/([^/]+)\/messages$/.exec(resource);
    if (chatMatch !== null) {
      return this.fetchMessage({ chatId: chatMatch[1]!, messageId });
    }
    const channelMatch = /^\/teams\/([^/]+)\/channels\/([^/]+)\/messages$/.exec(resource);
    if (channelMatch !== null) {
      return this.fetchMessage({ teamId: channelMatch[1]!, channelId: channelMatch[2]!, messageId });
    }
    return null;
  }

  /** Fan a ConnectorEvent out (used by the connector's receive()). */
  publishEvent(event: ConnectorEvent): void {
    this.bridge.publishEvent(event);
  }
}
