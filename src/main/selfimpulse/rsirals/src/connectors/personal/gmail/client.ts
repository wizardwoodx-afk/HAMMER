/**
 * Gmail API personal platform client: the complete real REST surface the
 * connector needs, behind the `GmailPlatformClient` port (mockable in tests).
 * The fetch implementation goes through data-core's authenticated RestJsonClient
 * (OAuth2 bearer + 401-refresh + rate-limit folding). Endpoints follow the
 * Gmail API v1 users/{userId} collection (labels, messages, threads, drafts
 * ignored, history, watch).
 */
import { RestJsonClient, requireJson, type HttpFetch } from '../data-core/http.js';
import type { AuthProvider } from '../../core/ports.js';
import type { GmailPayloadPart } from './mime.js';

/** Gmail label. */
export interface GmailLabel {
  id: string;
  name: string;
  type: 'system' | 'user';
}

/** One message list item (metadata-only). */
export interface GmailMessageListItem {
  id: string;
  threadId: string;
}

/** One page of the message list. */
export interface GmailMessageListPage {
  messages: GmailMessageListItem[];
  nextPageToken: string | null;
  resultSizeEstimate?: number;
}

/** A full Gmail message. */
export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string;
  historyId: string;
  internalDate: string;
  sizeEstimate: number;
  payload: GmailPayloadPart;
}

/** Modifier request (add/remove label ids). */
export interface GmailModifyRequest {
  addLabelIds?: string[];
  removeLabelIds?: string[];
}

/** One history record from users.history.list. */
export interface GmailHistoryRecord {
  id: string;
  messagesAdded?: Array<{ message: GmailMessageListItem & { labelIds?: string[] } }>;
  messagesDeleted?: Array<{ message: GmailMessageListItem }>;
  labelsAdded?: Array<{ message: GmailMessageListItem; labelIds: string[] }>;
  labelsRemoved?: Array<{ message: GmailMessageListItem; labelIds: string[] }>;
}

/** One page of the history feed. */
export interface GmailHistoryPage {
  history: GmailHistoryRecord[];
  nextPageToken: string | null;
  historyId: string;
}

/** Thread summary. */
export interface GmailThread {
  id: string;
  snippet: string;
  historyId: string;
  messages?: GmailMessageListItem[];
}

/**
 * The Gmail platform port — every connector capability maps onto exactly one
 * method here, so tests script a fake and the real client is the only place
 * HTTP appears.
 */
export interface GmailPlatformClient {
  /** GET /gmail/v1/users/me/profile — liveness probe. */
  getProfile(signal?: AbortSignal): Promise<{ emailAddress: string; historyId: string; messagesTotal: number }>;
  /** GET .../labels */
  listLabels(signal?: AbortSignal): Promise<GmailLabel[]>;
  /** GET .../labels/{id} */
  getLabel(id: string, signal?: AbortSignal): Promise<GmailLabel | null>;
  /** GET .../messages (q search, labelIds, pageToken). */
  listMessages(opts: { q?: string; labelIds?: readonly string[]; maxResults?: number; pageToken?: string | null }, signal?: AbortSignal): Promise<GmailMessageListPage>;
  /** GET .../messages/{id} with format=full|metadata|raw|snippet. */
  getMessage(id: string, format: 'full' | 'metadata' | 'raw' | 'snippet', signal?: AbortSignal): Promise<GmailMessage | null>;
  /** POST .../messages/send with a raw RFC 2822 base64url body. */
  sendMessage(rawBase64Url: string, threadId?: string | null, signal?: AbortSignal): Promise<GmailMessageListItem>;
  /** POST .../messages/{id}/modify — add/remove labels. */
  modifyMessage(id: string, mod: GmailModifyRequest, signal?: AbortSignal): Promise<GmailMessage>;
  /** POST .../messages/{id}/trash. */
  trashMessage(id: string, signal?: AbortSignal): Promise<GmailMessage>;
  /** DELETE .../messages/{id} (permanent — policy gated upstream). */
  deleteMessage(id: string, signal?: AbortSignal): Promise<void>;
  /** GET .../threads (same filters as messages). */
  listThreads(opts: { q?: string; labelIds?: readonly string[]; maxResults?: number; pageToken?: string | null }, signal?: AbortSignal): Promise<{ threads: GmailThread[]; nextPageToken: string | null }>;
  /** GET .../threads/{id}. */
  getThread(id: string, signal?: AbortSignal): Promise<GmailThread | null>;
  /** POST .../history/list since startHistoryId. */
  listHistory(opts: { startHistoryId: string; pageToken?: string | null; maxResults?: number; labelId?: string }, signal?: AbortSignal): Promise<GmailHistoryPage>;
  /** POST .../watch — Pub/Sub push registration (stub: returns null when the
   * project has no topic configured; the connector then polls history). */
  watch(opts: { topicName: string; labelIds?: readonly string[] }, signal?: AbortSignal): Promise<{ historyId: string; expirationMs: number } | null>;
}

/** Client construction options. */
export interface GmailClientOptions {
  auth: AuthProvider;
  fetch: HttpFetch;
  /** API base (default https://gmail.googleapis.com). */
  baseUrl?: string;
  now?: () => number;
}

/** Fetch-based Gmail client (real API surface). */
export class GmailHttpClient implements GmailPlatformClient {
  private readonly rest: RestJsonClient;

  constructor(opts: GmailClientOptions) {
    this.rest = new RestJsonClient({
      platform: 'gmail',
      baseUrl: opts.baseUrl ?? 'https://gmail.googleapis.com',
      auth: opts.auth,
      fetch: opts.fetch,
      now: opts.now,
    });
  }

  /** Rate-limit model (bucket snapshots). */
  get limits(): RestJsonClient['limits'] {
    return this.rest.limits;
  }

  async getProfile(signal?: AbortSignal): Promise<{ emailAddress: string; historyId: string; messagesTotal: number }> {
    const res = await this.rest.req({ path: '/gmail/v1/users/me/profile', signal }, signal);
    const json = requireJson(res, 'gmail', 'getProfile');
    return {
      emailAddress: String(json['emailAddress'] ?? ''),
      historyId: String(json['historyId'] ?? '0'),
      messagesTotal: Number(json['messagesTotal'] ?? 0),
    };
  }

  async listLabels(signal?: AbortSignal): Promise<GmailLabel[]> {
    const res = await this.rest.req({ path: '/gmail/v1/users/me/labels', signal }, signal);
    const json = requireJson(res, 'gmail', 'listLabels');
    const labels = json['labels'];
    if (!Array.isArray(labels)) return [];
    return labels.map((raw) => {
      const l = raw as Record<string, unknown>;
      return {
        id: String(l['id'] ?? ''),
        name: String(l['name'] ?? ''),
        type: l['type'] === 'user' ? 'user' : 'system',
      };
    });
  }

  async getLabel(id: string, signal?: AbortSignal): Promise<GmailLabel | null> {
    const res = await this.rest.req({ path: `/gmail/v1/users/me/labels/${encodeURIComponent(id)}`, signal }, signal);
    if (res.status === 404) return null;
    const json = requireJson(res, 'gmail', 'getLabel');
    return {
      id: String(json['id'] ?? id),
      name: String(json['name'] ?? ''),
      type: json['type'] === 'user' ? 'user' : 'system',
    };
  }

  async listMessages(opts: { q?: string; labelIds?: readonly string[]; maxResults?: number; pageToken?: string | null }, signal?: AbortSignal): Promise<GmailMessageListPage> {
    const query: Record<string, string | number | undefined> = {
      maxResults: opts.maxResults ?? 50,
      q: opts.q,
      pageToken: opts.pageToken ?? undefined,
    };
    if (opts.labelIds !== undefined && opts.labelIds.length > 0) {
      query['labelIds'] = opts.labelIds.join(',');
    }
    const res = await this.rest.req({ path: '/gmail/v1/users/me/messages', query, signal }, signal);
    const json = requireJson(res, 'gmail', 'listMessages');
    const messages = Array.isArray(json['messages']) ? (json['messages'] as Array<Record<string, unknown>>) : [];
    return {
      messages: messages.map((m) => ({ id: String(m['id'] ?? ''), threadId: String(m['threadId'] ?? '') })),
      nextPageToken: typeof json['nextPageToken'] === 'string' ? (json['nextPageToken'] as string) : null,
      resultSizeEstimate: typeof json['resultSizeEstimate'] === 'number' ? (json['resultSizeEstimate'] as number) : undefined,
    };
  }

  async getMessage(id: string, format: 'full' | 'metadata' | 'raw' | 'snippet', signal?: AbortSignal): Promise<GmailMessage | null> {
    const res = await this.rest.req({
      path: `/gmail/v1/users/me/messages/${encodeURIComponent(id)}`,
      query: { format },
      signal,
      allowStatuses: [404],
    }, signal);
    if (res.status === 404) return null;
    const json = requireJson(res, 'gmail', 'getMessage');
    return parseGmailMessage(json);
  }

  async sendMessage(rawBase64Url: string, threadId?: string | null, signal?: AbortSignal): Promise<GmailMessageListItem> {
    const body: Record<string, unknown> = { raw: rawBase64Url };
    if (threadId !== null && threadId !== undefined) body['threadId'] = threadId;
    const res = await this.rest.req({
      method: 'POST',
      path: '/gmail/v1/users/me/messages/send',
      json: body,
      signal,
    }, signal);
    const json = requireJson(res, 'gmail', 'sendMessage');
    return { id: String(json['id'] ?? ''), threadId: String(json['threadId'] ?? '') };
  }

  async modifyMessage(id: string, mod: GmailModifyRequest, signal?: AbortSignal): Promise<GmailMessage> {
    const res = await this.rest.req({
      method: 'POST',
      path: `/gmail/v1/users/me/messages/${encodeURIComponent(id)}/modify`,
      json: { addLabelIds: mod.addLabelIds ?? [], removeLabelIds: mod.removeLabelIds ?? [] },
      signal,
    }, signal);
    const json = requireJson(res, 'gmail', 'modifyMessage');
    return parseGmailMessage(json);
  }

  async trashMessage(id: string, signal?: AbortSignal): Promise<GmailMessage> {
    const res = await this.rest.req({
      method: 'POST',
      path: `/gmail/v1/users/me/messages/${encodeURIComponent(id)}/trash`,
      json: {},
      signal,
    }, signal);
    const json = requireJson(res, 'gmail', 'trashMessage');
    return parseGmailMessage(json);
  }

  async deleteMessage(id: string, signal?: AbortSignal): Promise<void> {
    await this.rest.req({
      method: 'DELETE',
      path: `/gmail/v1/users/me/messages/${encodeURIComponent(id)}`,
      signal,
    }, signal);
  }

  async listThreads(opts: { q?: string; labelIds?: readonly string[]; maxResults?: number; pageToken?: string | null }, signal?: AbortSignal): Promise<{ threads: GmailThread[]; nextPageToken: string | null }> {
    const query: Record<string, string | number | undefined> = {
      maxResults: opts.maxResults ?? 50,
      q: opts.q,
      pageToken: opts.pageToken ?? undefined,
    };
    if (opts.labelIds !== undefined && opts.labelIds.length > 0) {
      query['labelIds'] = opts.labelIds.join(',');
    }
    const res = await this.rest.req({ path: '/gmail/v1/users/me/threads', query, signal }, signal);
    const json = requireJson(res, 'gmail', 'listThreads');
    const threads = Array.isArray(json['threads']) ? (json['threads'] as Array<Record<string, unknown>>) : [];
    return {
      threads: threads.map((t) => ({
        id: String(t['id'] ?? ''),
        snippet: String(t['snippet'] ?? ''),
        historyId: String(t['historyId'] ?? '0'),
      })),
      nextPageToken: typeof json['nextPageToken'] === 'string' ? (json['nextPageToken'] as string) : null,
    };
  }

  async getThread(id: string, signal?: AbortSignal): Promise<GmailThread | null> {
    const res = await this.rest.req({ path: `/gmail/v1/users/me/threads/${encodeURIComponent(id)}`, signal, allowStatuses: [404] }, signal);
    if (res.status === 404) return null;
    const json = requireJson(res, 'gmail', 'getThread');
    return {
      id: String(json['id'] ?? id),
      snippet: String(json['snippet'] ?? ''),
      historyId: String(json['historyId'] ?? '0'),
    };
  }

  async listHistory(opts: { startHistoryId: string; pageToken?: string | null; maxResults?: number; labelId?: string }, signal?: AbortSignal): Promise<GmailHistoryPage> {
    const res = await this.rest.req({
      method: 'POST',
      path: '/gmail/v1/users/me/history/list',
      allowStatuses: [404],
      json: {
        startHistoryId: opts.startHistoryId,
        pageToken: opts.pageToken ?? undefined,
        maxResults: opts.maxResults ?? 100,
        labelId: opts.labelId,
      },
      signal,
    }, signal);
    if (res.status === 404) {
      // history expired: caller must full-resync (Gmail returns 404 when the
      // startHistoryId is too old to serve)
      return { history: [], nextPageToken: null, historyId: opts.startHistoryId };
    }
    const json = requireJson(res, 'gmail', 'listHistory');
    const history = Array.isArray(json['history']) ? (json['history'] as Array<Record<string, unknown>>) : [];
    return {
      history: history.map(parseHistoryRecord),
      nextPageToken: typeof json['nextPageToken'] === 'string' ? (json['nextPageToken'] as string) : null,
      historyId: String(json['historyId'] ?? opts.startHistoryId),
    };
  }

  async watch(opts: { topicName: string; labelIds?: readonly string[] }, signal?: AbortSignal): Promise<{ historyId: string; expirationMs: number } | null> {
    if (opts.topicName.length === 0) return null; // no Pub/Sub topic configured: poll instead
    const res = await this.rest.req({
      method: 'POST',
      path: '/gmail/v1/users/me/watch',
      json: { topicName: opts.topicName, labelIds: opts.labelIds ? [...opts.labelIds] : ['INBOX'] },
      signal,
    }, signal);
    const json = requireJson(res, 'gmail', 'watch');
    return {
      historyId: String(json['historyId'] ?? '0'),
      expirationMs: typeof json['expiration'] === 'string' ? Number(json['expiration']) : 0,
    };
  }
}

/** Parse a raw Gmail message JSON record. */
export function parseGmailMessage(json: Record<string, unknown>): GmailMessage {
  const payload = json['payload'];
  return {
    id: String(json['id'] ?? ''),
    threadId: String(json['threadId'] ?? ''),
    labelIds: Array.isArray(json['labelIds']) ? (json['labelIds'] as unknown[]).map(String) : [],
    snippet: String(json['snippet'] ?? ''),
    historyId: String(json['historyId'] ?? '0'),
    internalDate: String(json['internalDate'] ?? '0'),
    sizeEstimate: Number(json['sizeEstimate'] ?? 0),
    payload: (payload === null || typeof payload !== 'object' ? {} : (payload as GmailPayloadPart)),
  };
}

/** Parse one history record. */
export function parseHistoryRecord(raw: Record<string, unknown>): GmailHistoryRecord {
  const mapMsg = (m: unknown): GmailMessageListItem & { labelIds?: string[] } => {
    const r = (m ?? {}) as Record<string, unknown>;
    return {
      id: String(r['id'] ?? ''),
      threadId: String(r['threadId'] ?? ''),
      ...(Array.isArray(r['labelIds']) ? { labelIds: (r['labelIds'] as unknown[]).map(String) } : {}),
    };
  };
  const rec: GmailHistoryRecord = { id: String(raw['id'] ?? '') };
  if (Array.isArray(raw['messagesAdded'])) {
    rec.messagesAdded = (raw['messagesAdded'] as Array<Record<string, unknown>>).map((e) => ({
      message: mapMsg(e['message']),
    }));
  }
  if (Array.isArray(raw['messagesDeleted'])) {
    rec.messagesDeleted = (raw['messagesDeleted'] as Array<Record<string, unknown>>).map((e) => ({
      message: mapMsg(e['message']),
    }));
  }
  if (Array.isArray(raw['labelsAdded'])) {
    rec.labelsAdded = (raw['labelsAdded'] as Array<Record<string, unknown>>).map((e) => ({
      message: mapMsg(e['message']),
      labelIds: Array.isArray(e['labelIds']) ? (e['labelIds'] as unknown[]).map(String) : [],
    }));
  }
  if (Array.isArray(raw['labelsRemoved'])) {
    rec.labelsRemoved = (raw['labelsRemoved'] as Array<Record<string, unknown>>).map((e) => ({
      message: mapMsg(e['message']),
      labelIds: Array.isArray(e['labelIds']) ? (e['labelIds'] as unknown[]).map(String) : [],
    }));
  }
  return rec;
}
