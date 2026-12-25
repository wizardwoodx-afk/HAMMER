/**
 * Matrix CS API surface (personal connector): matrix-js-sdk-style calls over
 * the PlatformClient port — /login (m.login.password → access token), /sync
 * (since cursor + timeout), /send (m.room.message with txn ids), /messages,
 * /joined_rooms, room state + members, /typing, /receipts, and profile.
 * Auth uses the Bearer access token injected per request.
 */
import type { PlatformClient } from '../platform-client.js';
import { ConnectorAuthFailedError, ConnectorPlatformError } from '../../core/errors/index.js';
import type { AuthProvider, TokenBundle, TokenSummary } from '../../core/ports.js';
import type { AuthKind } from '../../core/schemas/auth.js';
import {
  MatrixJoinedRoomsResponseSchema,
  MatrixLoginResponseSchema,
  MatrixRoomEventSchema,
  MatrixSendResponseSchema,
  MatrixSyncResponseSchema,
  type MatrixLoginResponse,
  type MatrixRoomEvent,
  type MatrixSyncResponse,
} from './schemas.js';

/** One /sync result + its rooms flattened for the transport cursor. */
export interface MatrixSyncBatch {
  sync: MatrixSyncResponse;
  /** Timeline events annotated with their room id. */
  events: Array<{ roomId: string; event: MatrixRoomEvent }>;
  nextBatch: string;
}

/** Room state snapshot (name / members / encryption). */
export interface MatrixRoomState {
  roomId: string;
  name: string;
  members: Array<{ userId: string; displayName: string | null }>;
  encrypted: boolean;
}

/**
 * MatrixClientApi — typed wrapper over the CS API. Every response is schema
 * validated; non-2xx maps to ConnectorPlatformError with the standard error
 * body ({"errcode": "M_...", "error": "..."}).
 */
export class MatrixClientApi {
  constructor(private readonly http: PlatformClient) {}

  /** POST /_matrix/client/v3/login (m.login.password). */
  async loginPassword(username: string, password: string, signal?: AbortSignal): Promise<MatrixLoginResponse> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: '/_matrix/client/v3/login',
      body: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: username },
        password,
        initial_device_display_name: 'rsirals-personal-connector',
      },
      bucket: 'matrix:login',
      signal,
    });
    return MatrixLoginResponseSchema.parse(res.json);
  }

  /** GET /_matrix/client/v3/sync?since=…&timeout=… (long poll). */
  async sync(since: string | null, timeoutS: number, signal?: AbortSignal): Promise<MatrixSyncBatch> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/_matrix/client/v3/sync',
      query: { since: since ?? undefined, timeout: timeoutS * 1000 },
      bucket: 'matrix:sync',
      signal,
    });
    const sync = MatrixSyncResponseSchema.parse(res.json);
    const events: MatrixSyncBatch['events'] = [];
    for (const [roomId, room] of Object.entries(sync.rooms.join)) {
      for (const event of room.timeline.events) {
        events.push({ roomId, event });
      }
    }
    return { sync, events, nextBatch: sync.next_batch };
  }

  /** PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}. */
  async sendMessage(roomId: string, txnId: string, content: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const res = await this.http.request<unknown>({
      method: 'PUT',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`,
      body: content,
      bucket: 'matrix:send',
      signal,
    });
    return MatrixSendResponseSchema.parse(res.json).event_id;
  }

  /** GET /_matrix/client/v3/rooms/{roomId}/messages (history page). */
  async messages(roomId: string, opts: { from?: string | null; limit?: number; dir?: 'b' | 'f' } = {}, signal?: AbortSignal): Promise<{ events: MatrixRoomEvent[]; end: string | null }> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages`,
      query: { from: opts.from ?? undefined, limit: opts.limit ?? 50, dir: opts.dir ?? 'b' },
      bucket: 'matrix:messages',
      signal,
    });
    const json = (res.json ?? {}) as { chunk?: unknown[]; end?: string | null };
    const events = (json.chunk ?? []).map((raw) => MatrixRoomEventSchema.parse(raw));
    return { events, end: json.end ?? null };
  }

  /** GET /_matrix/client/v3/joined_rooms. */
  async joinedRooms(signal?: AbortSignal): Promise<string[]> {
    const res = await this.http.request<unknown>({ method: 'GET', path: '/_matrix/client/v3/joined_rooms', bucket: 'matrix:rooms', signal });
    return MatrixJoinedRoomsResponseSchema.parse(res.json).joined_rooms;
  }

  /** GET one room state event (e.g. m.room.name, m.room.member). */
  async stateEvent(roomId: string, eventType: string, stateKey: string, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(eventType)}/${encodeURIComponent(stateKey)}`,
      bucket: 'matrix:rooms',
      signal,
    });
    if (res.json === null || typeof res.json !== 'object') return null;
    return res.json as Record<string, unknown>;
  }

  /** GET all room state (name / members / encryption detection). */
  async roomState(roomId: string, signal?: AbortSignal): Promise<MatrixRoomState> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state`,
      bucket: 'matrix:rooms',
      signal,
    });
    const list = Array.isArray(res.json) ? res.json : [];
    const events = list.map((raw) => MatrixRoomEventSchema.parse(raw));
    let name = roomId;
    const members: MatrixRoomState['members'] = [];
    let encrypted = false;
    for (const event of events) {
      if (event.type === 'm.room.name' && event.state_key === '') {
        name = typeof event.content['name'] === 'string' ? (event.content['name'] as string) : roomId;
      } else if (event.type === 'm.room.member' && event.state_key !== null) {
        members.push({ userId: event.state_key, displayName: typeof event.content['displayname'] === 'string' ? (event.content['displayname'] as string) : null });
      } else if (event.type === 'm.room.encryption') {
        encrypted = true;
      }
    }
    return { roomId, name, members, encrypted };
  }

  /** PUT /_matrix/client/v3/rooms/{roomId}/typing/{userId}. */
  async setTyping(roomId: string, userId: string, typing: boolean, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    await this.http.request({
      method: 'PUT',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/typing/${encodeURIComponent(userId)}`,
      body: { typing, timeout: timeoutMs },
      bucket: 'matrix:typing',
      signal,
    });
  }

  /** POST /_matrix/client/v3/rooms/{roomId}/receipt/m.read/{eventId}. */
  async readReceipt(roomId: string, eventId: string, signal?: AbortSignal): Promise<void> {
    await this.http.request({
      method: 'POST',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/receipt/m.read/${encodeURIComponent(eventId)}`,
      body: {},
      bucket: 'matrix:receipts',
      signal,
    });
  }

  /** GET /_matrix/client/v3/profile/{userId}/displayname. */
  async displayname(userId: string, signal?: AbortSignal): Promise<string | null> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/displayname`,
      bucket: 'matrix:profile',
      signal,
    });
    const json = res.json as { displayname?: string } | null;
    return json?.displayname ?? null;
  }
}

/**
 * MatrixLoginAuthProvider — a one-shot password login wrapped in the
 * AuthProvider port (personal device-token style): the /login exchange runs
 * on first acquire; the access token is cached and never refreshed by
 * re-login (invalidation requires the operator to re-provision).
 */
export class MatrixLoginAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'matrix';
  readonly kind: AuthKind = 'bot-token';
  readonly scopes: readonly string[] = [];
  private bundle: TokenBundle | null = null;

  constructor(
    private readonly login: (signal?: AbortSignal) => Promise<MatrixLoginResponse>,
    private readonly now: () => number = Date.now,
  ) {
    this.id = 'matrix-login-auth';
  }

  get expiresAt(): number | null {
    return this.bundle?.expiresAt ?? null;
  }

  summary(): TokenSummary {
    if (this.bundle === null) {
      return {
        tokenType: 'Bearer',
        expiresAt: null,
        scopes: [],
        obtainedAt: 0,
        accountId: null,
        hasRefreshToken: false,
        fingerprint: 'unissued',
      };
    }
    return {
      tokenType: this.bundle.tokenType,
      expiresAt: this.bundle.expiresAt,
      scopes: this.bundle.scopes,
      obtainedAt: this.bundle.obtainedAt,
      accountId: this.bundle.accountId,
      hasRefreshToken: this.bundle.refreshToken !== null,
      fingerprint: `matrix-${this.bundle.accountId ?? 'unknown'}`,
    };
  }

  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.bundle !== null) return this.bundle;
    const response = await this.login(signal);
    this.bundle = {
      accessToken: response.access_token,
      tokenType: 'Bearer',
      refreshToken: null,
      expiresAt: response.expires_in_ms !== null ? this.now() + response.expires_in_ms : null,
      scopes: [],
      obtainedAt: this.now(),
      accountId: response.user_id,
    };
    return this.bundle;
  }

  async refresh(): Promise<TokenBundle> {
    throw new ConnectorAuthFailedError('matrix access tokens are not refreshable via password login; re-provision the credential', 'matrix', 'not_refreshable');
  }

  async invalidate(): Promise<void> {
    this.bundle = null;
  }
}

/** Throw when the homeserver returns a structured Matrix error. */
export function matrixError(status: number, body: unknown): ConnectorPlatformError {
  const rec = body as { errcode?: string; error?: string } | null;
  return new ConnectorPlatformError(
    `matrix error ${rec?.errcode ?? 'M_UNKNOWN'}: ${rec?.error ?? 'unknown'}`,
    'matrix',
    { platformCode: rec?.errcode, status },
  );
}
