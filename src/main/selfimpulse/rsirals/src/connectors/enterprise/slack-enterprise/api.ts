/**
 * Slack enterprise Web API surface (org-grade): chat.postMessage with blocks,
 * conversations.list, Enterprise Grid admin APIs (admin.teams.list for grid
 * workspaces, admin.users.list for org users), and the audit logs API read.
 * All calls run through the enterprise client (tenant + rate folding + typed
 * errors) and carry the org-level bot token.
 */
import type { EnterpriseHttpClient } from '../client.js';
import { ConnectorPlatformError } from '../../core/errors/index.js';
import {
  SlackAdminTeamsListResponseSchema,
  SlackAdminUsersListResponseSchema,
  SlackAuditLogsResponseSchema,
  SlackAuthTestResponseSchema,
  SlackChatPostResponseSchema,
  SlackConversationsListResponseSchema,
  parseSlackEnterprisePayload,
  type SlackAdminTeam,
  type SlackAdminUser,
  type SlackAuditLogEntry,
  type SlackConversation,
} from './schemas.js';

/** One chat.postMessage input (enterprise: blocks-capable). */
export interface SlackEnterprisePostInput {
  channelId: string;
  /** mrkdwn text (fallback for notifications). */
  text: string;
  threadTs?: string | null;
  /** Block Kit blocks (section/header/divider — built via mrkdwn helpers). */
  blocks?: readonly unknown[];
  /** Broadcast the reply to the channel. */
  replyBroadcast?: boolean;
  /** Metadata event tag (idempotency). */
  metadata?: string | null;
}

/**
 * SlackEnterpriseApi — the org-level Web API wrapper. `call()` validates the
 * `ok` convention (Slack returns HTTP 200 with ok:false for app errors) and
 * throws a typed platform error carrying the Slack code.
 */
export class SlackEnterpriseApi {
  constructor(private readonly http: EnterpriseHttpClient) {}

  /** auth.test: org identity probe. */
  async authTest(signal?: AbortSignal): Promise<{ userId: string; teamId: string; enterpriseId: string | null }> {
    const res = await this.http.request<unknown>({ method: 'POST', path: '/auth.test', body: {}, signal, bucket: 'slack:auth.test' });
    const parsed = parseSlackEnterprisePayload(SlackAuthTestResponseSchema, this.requireOk(res.json, 'auth.test'), 'auth.test');
    return { userId: parsed.user_id, teamId: parsed.team_id, enterpriseId: parsed.enterprise_id };
  }

  /** chat.postMessage with optional Block Kit blocks. */
  async postMessage(input: SlackEnterprisePostInput, signal?: AbortSignal): Promise<{ channel: string; ts: string }> {
    const body: Record<string, unknown> = {
      channel: input.channelId,
      text: input.text,
      link_names: false,
    };
    if (input.threadTs !== null && input.threadTs !== undefined) body['thread_ts'] = input.threadTs;
    if (input.replyBroadcast) body['reply_broadcast'] = true;
    if (input.blocks !== undefined && input.blocks.length > 0) body['blocks'] = [...input.blocks];
    if (input.metadata !== null && input.metadata !== undefined) body['metadata'] = { event_type: 'rsirals_enterprise_send', event_payload: { tag: input.metadata } };
    const res = await this.http.request<unknown>({ method: 'POST', path: '/chat.postMessage', body, signal, bucket: 'slack:chat.postMessage' });
    const parsed = parseSlackEnterprisePayload(SlackChatPostResponseSchema, this.requireOk(res.json, 'chat.postMessage'), 'chat.postMessage');
    return { channel: parsed.channel, ts: parsed.ts };
  }

  /** conversations.list (paginated, org workspaces' channels). */
  async listConversations(signal?: AbortSignal, maxPages = 10): Promise<SlackConversation[]> {
    const out: SlackConversation[] = [];
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const res = await this.http.request<unknown>({
        method: 'POST',
        path: '/conversations.list',
        body: { types: 'public_channel,private_channel', limit: 200, ...(cursor.length > 0 ? { cursor } : {}) },
        signal,
        bucket: 'slack:conversations.list',
      });
      const parsed = parseSlackEnterprisePayload(SlackConversationsListResponseSchema, this.requireOk(res.json, 'conversations.list'), 'conversations.list');
      out.push(...parsed.channels);
      cursor = parsed.response_metadata?.next_cursor ?? '';
      if (cursor.length === 0) break;
    }
    return out;
  }

  /** admin.teams.list — enumerate Enterprise Grid workspaces. */
  async listGridWorkspaces(signal?: AbortSignal, maxPages = 10): Promise<SlackAdminTeam[]> {
    const out: SlackAdminTeam[] = [];
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const res = await this.http.request<unknown>({
        method: 'POST',
        path: '/admin.teams.list',
        body: { limit: 200, ...(cursor.length > 0 ? { cursor } : {}) },
        signal,
        bucket: 'slack:admin.teams.list',
      });
      const parsed = parseSlackEnterprisePayload(SlackAdminTeamsListResponseSchema, this.requireOk(res.json, 'admin.teams.list'), 'admin.teams.list');
      out.push(...parsed.teams);
      cursor = parsed.response_metadata?.next_cursor ?? '';
      if (cursor.length === 0) break;
    }
    return out;
  }

  /** admin.users.list — org-wide users (Grid). */
  async listOrgUsers(opts: { teamId?: string; limit?: number; signal?: AbortSignal } = {}, maxPages = 10): Promise<SlackAdminUser[]> {
    const out: SlackAdminUser[] = [];
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const res = await this.http.request<unknown>({
        method: 'POST',
        path: '/admin.users.list',
        body: { limit: opts.limit ?? 200, ...(opts.teamId ? { team_id: opts.teamId } : {}), ...(cursor.length > 0 ? { cursor } : {}) },
        signal: opts.signal,
        bucket: 'slack:admin.users.list',
      });
      const parsed = parseSlackEnterprisePayload(SlackAdminUsersListResponseSchema, this.requireOk(res.json, 'admin.users.list'), 'admin.users.list');
      out.push(...parsed.users);
      cursor = parsed.response_metadata?.next_cursor ?? '';
      if (cursor.length === 0) break;
    }
    return out;
  }

  /** Audit logs API read (org audit trail; requires the audit:read scope). */
  async readAuditLogs(opts: { limit?: number; cursor?: string | null; latest?: number | null; action?: string | null; signal?: AbortSignal } = {}): Promise<{ entries: SlackAuditLogEntry[]; cursor: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/logs',
      query: {
        limit: opts.limit ?? 100,
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
        ...(opts.latest ? { latest: Math.floor(opts.latest / 1000) } : {}),
        ...(opts.action ? { action: opts.action } : {}),
      },
      signal: opts.signal,
      bucket: 'slack:audit.logs',
    });
    const parsed = parseSlackEnterprisePayload(SlackAuditLogsResponseSchema, this.requireOk(res.json, 'audit logs'), 'audit logs');
    return { entries: parsed.logs, cursor: parsed.response_metadata?.next_cursor.length ? parsed.response_metadata.next_cursor : null };
  }

  /** Raw Web API call with ok:false checking (connector extension methods). */
  async httpMessage(req: { method: 'GET' | 'POST'; path: string; body?: unknown; signal?: AbortSignal; bucket?: string }): Promise<unknown> {
    const res = await this.http.request<unknown>({
      method: req.method,
      path: req.path,
      body: req.body,
      signal: req.signal,
      bucket: req.bucket,
    });
    return this.requireOk(res.json, req.path);
  }

  /** Slack's ok:false convention → typed platform error. */
  private requireOk(json: unknown, what: string): unknown {
    if (json !== null && typeof json === 'object' && 'ok' in json) {
      const ok = (json as Record<string, unknown>)['ok'];
      if (ok === false) {
        const error = (json as Record<string, unknown>)['error'];
        throw new ConnectorPlatformError(`slack ${what} failed: ${typeof error === 'string' ? error : 'unknown error'}`, 'slack', {
          platformCode: typeof error === 'string' ? error : undefined,
          status: 200,
        });
      }
    }
    return json;
  }
}

/**
 * Build a minimal Block Kit payload from markdown text: a section block with
 * mrkdwn text, an optional header for the first heading line, and a divider
 * between paragraphs. Kept deliberately small — Slack blocks are a full
 * surface and the agent layer maps rich blocks separately.
 */
export function markdownToSlackBlocks(text: string): Array<Record<string, unknown>> {
  const lines = text.split('\n');
  const blocks: Array<Record<string, unknown>> = [];
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.trim().length === 0) {
      if (current.length > 0) {
        paragraphs.push(current.join('\n'));
        current = [];
      }
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) paragraphs.push(current.join('\n'));
  for (const paragraph of paragraphs) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(paragraph);
    if (heading !== null && blocks.length === 0) {
      blocks.push({ type: 'header', text: { type: 'plain_text', text: heading[2]!.slice(0, 150) } });
      continue;
    }
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: paragraph.slice(0, 2900) } });
  }
  if (blocks.length > 1) {
    blocks.splice(1, 0, { type: 'divider' });
  }
  return blocks;
}
