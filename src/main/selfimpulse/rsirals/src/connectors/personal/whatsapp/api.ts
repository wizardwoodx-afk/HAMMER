/**
 * WhatsApp bridge API surface (personal connector): the local whatsapp-web
 * bridge REST calls through the PlatformClient port — pairing start/QR
 * refresh/confirm/logout, the event feed (cursor-driven, consumed by the
 * core LongPollTransport), text/media/voice-note sends, chat presence,
 * and read receipts.
 */
import type { PlatformClient } from '../platform-client.js';
import { ConnectorPlatformError } from '../../core/errors/index.js';
import type { WhatsAppAccount, WhatsAppFeedEvent, WhatsAppSessionEvent } from './schemas.js';
import { WhatsAppAccountSchema, WhatsAppFeedEventSchema, WhatsAppSessionEventSchema } from './schemas.js';

/** Session bootstrap result (pair/start). */
export interface PairingStart {
  status: 'qr' | 'authenticated';
  qr: string | null;
  attempt: number;
  expiresAt: number | null;
  account: WhatsAppAccount | null;
  /** Fresh session credentials when status='authenticated'. */
  session: string | null;
}

/** QR refresh result. */
export interface QrRefresh {
  status: 'qr' | 'authenticated' | 'timeout';
  qr: string | null;
  attempt: number;
}

/** Outbound media body (base64 payload — a real bridge buffers uploads). */
export interface MediaUpload {
  type: 'image' | 'video' | 'audio' | 'document' | 'ptt';
  base64: string;
  filename: string;
  mimetype: string;
  durationMs?: number;
}

/** Sent message result. */
export interface SentMessage {
  id: string;
  chatId: string;
  timestamp: number;
}

/**
 * WhatsAppBridgeApi — typed wrapper over the bridge. Non-2xx responses map
 * to ConnectorPlatformError; ok:false-style bodies map the same way.
 */
export class WhatsAppBridgeApi {
  constructor(private readonly http: PlatformClient) {}

  /** POST /pair/start — resume a stored session or begin QR pairing. */
  async startPairing(storedSession: string | null, signal?: AbortSignal): Promise<PairingStart> {
    const body: Record<string, unknown> = storedSession !== null ? { session: storedSession } : {};
    const res = await this.http.request<{ status?: string; qr?: string; attempt?: number; expiresAt?: number; session?: string }>({
      method: 'POST',
      path: '/pair/start',
      body,
      bucket: 'whatsapp:pair',
      signal,
    });
    const json = res.json ?? {};
    const status = json.status === 'qr' ? 'qr' : 'authenticated';
    return {
      status,
      qr: typeof json.qr === 'string' ? json.qr : null,
      attempt: typeof json.attempt === 'number' ? json.attempt : 1,
      expiresAt: typeof json.expiresAt === 'number' ? json.expiresAt : null,
      account: status === 'authenticated' ? WhatsAppAccountSchema.parse({ wid: json.session ?? 'me@c.us' }) : null,
      session: typeof json.session === 'string' ? json.session : null,
    };
  }

  /** POST /pair/qr — refresh the QR code. */
  async refreshQr(attempt: number, signal?: AbortSignal): Promise<QrRefresh> {
    const res = await this.http.request<{ status?: string; qr?: string; attempt?: number }>({
      method: 'POST',
      path: '/pair/qr',
      body: { attempt },
      bucket: 'whatsapp:pair',
      signal,
    });
    const json = res.json ?? {};
    const status = json.status === 'qr' ? 'qr' : json.status === 'timeout' ? 'timeout' : 'authenticated';
    return { status, qr: typeof json.qr === 'string' ? json.qr : null, attempt: typeof json.attempt === 'number' ? json.attempt : attempt };
  }

  /** POST /pair/confirm — confirm the session is ready (multi-device linked). */
  async confirmReady(signal?: AbortSignal): Promise<WhatsAppAccount> {
    const res = await this.http.request<{ account?: unknown }>({ method: 'POST', path: '/pair/confirm', body: {}, bucket: 'whatsapp:pair', signal });
    const json = res.json ?? {};
    if (json.account === undefined || json.account === null) {
      throw new ConnectorPlatformError('whatsapp bridge /pair/confirm missing account', 'whatsapp', { status: res.status });
    }
    return WhatsAppAccountSchema.parse(json.account);
  }

  /** POST /pair/logout — destroy the linked session. */
  async logout(signal?: AbortSignal): Promise<void> {
    await this.http.request({ method: 'POST', path: '/pair/logout', body: {}, bucket: 'whatsapp:pair', signal });
  }

  /**
   * GET /events?cursor=… — the bridge feed (session + message events).
   * Cursor-driven so the core LongPollTransport drives it.
   */
  async feed(cursor: string | null, signal?: AbortSignal): Promise<{ sessionEvents: WhatsAppSessionEvent[]; messageEvents: WhatsAppFeedEvent[]; cursor: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/events',
      query: { cursor: cursor ?? undefined },
      bucket: 'whatsapp:feed',
      signal,
    });
    const json = (res.json ?? {}) as { session?: unknown[]; messages?: unknown[]; cursor?: string | null };
    const sessionEvents = (json.session ?? []).map((raw) => WhatsAppSessionEventSchema.parse(raw));
    const messageEvents = (json.messages ?? []).map((raw) => WhatsAppFeedEventSchema.parse(raw));
    return { sessionEvents, messageEvents, cursor: json.cursor ?? cursor };
  }

  /** POST /chats/{chatId}/messages — send text. */
  async sendText(chatId: string, body: string, signal?: AbortSignal): Promise<SentMessage> {
    const res = await this.http.request<Partial<SentMessage>>({
      method: 'POST',
      path: `/chats/${encodeURIComponent(chatId)}/messages`,
      body: { type: 'text', body },
      bucket: 'whatsapp:send',
      signal,
    });
    return this.sent(res.json ?? {}, chatId);
  }

  /** POST /chats/{chatId}/media — send media (base64 upload). */
  async sendMedia(chatId: string, media: MediaUpload, caption: string, signal?: AbortSignal): Promise<SentMessage> {
    const res = await this.http.request<Partial<SentMessage>>({
      method: 'POST',
      path: `/chats/${encodeURIComponent(chatId)}/media`,
      body: { ...media, caption },
      bucket: 'whatsapp:send',
      signal,
    });
    return this.sent(res.json ?? {}, chatId);
  }

  /** POST /chats/{chatId}/presence — typing / recording indicators. */
  async chatPresence(chatId: string, presence: 'typing' | 'recording' | 'paused', signal?: AbortSignal): Promise<void> {
    await this.http.request({
      method: 'POST',
      path: `/chats/${encodeURIComponent(chatId)}/presence`,
      body: { presence },
      bucket: 'whatsapp:presence',
      signal,
    });
  }

  /** POST /chats/{chatId}/seen — mark chat read. */
  async sendSeen(chatId: string, signal?: AbortSignal): Promise<void> {
    await this.http.request({
      method: 'POST',
      path: `/chats/${encodeURIComponent(chatId)}/seen`,
      body: {},
      bucket: 'whatsapp:presence',
      signal,
    });
  }

  /** GET /chats — chat enumeration (group vs DM). */
  async listChats(signal?: AbortSignal): Promise<Array<{ id: string; isGroup: boolean; name: string | null; participantCount: number | null }>> {
    const res = await this.http.request<unknown[]>({ method: 'GET', path: '/chats', bucket: 'whatsapp:chats', signal });
    const list = Array.isArray(res.json) ? res.json : [];
    return list.map((raw) => {
      const rec = raw as Record<string, unknown>;
      return {
        id: String(rec['id'] ?? ''),
        isGroup: rec['isGroup'] === true,
        name: typeof rec['name'] === 'string' ? rec['name'] : null,
        participantCount: typeof rec['participantCount'] === 'number' ? rec['participantCount'] : null,
      };
    }).filter((chat) => chat.id.length > 0);
  }

  private sent(res: Partial<SentMessage>, chatId: string): SentMessage {
    if (typeof res.id !== 'string' || typeof res.timestamp !== 'number') {
      throw new ConnectorPlatformError('whatsapp bridge send returned a malformed result', 'whatsapp', { status: 200 });
    }
    return { id: res.id, chatId: res.chatId ?? chatId, timestamp: res.timestamp };
  }
}
