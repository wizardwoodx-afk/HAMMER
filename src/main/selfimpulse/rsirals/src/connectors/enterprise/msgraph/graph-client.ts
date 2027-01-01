/**
 * Microsoft Graph API client (enterprise msgraph): the raw request surface
 * every Graph sub-module (teams/mail/calendar/files) builds on — plus the
 * three Graph-specific orchestration pieces:
 *   1. $batch orchestration (chunks of ≤20, 429 continuation with Retry-After)
 *   2. delta queries (skiptoken pagination until @odata.deltaLink)
 *   3. change-notification subscriptions (create/renew/delete + the webhook
 *      validation handshake)
 * All calls run through the EnterpriseHttpClient port with the tenant
 * threaded in (residency routing + consistency-level headers).
 */
import type { EnterpriseHttpClient, EnterpriseHttpRequest } from '../client.js';
import { ConnectorPlatformError, ConnectorValidationError } from '../../core/errors/index.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import type { TenantContext } from '../tenant.js';
import {
  GraphBatchResponseItemSchema,
  GraphBatchResponseSchema,
  GraphDeltaPageSchema,
  GraphSubscriptionSchema,
  parseGraphPayload,
  type GraphBatchRequestItem,
  type GraphBatchResponse,
  type GraphBatchResponseItem,
  type GraphSubscription,
} from './schemas.js';

/** Options for the Graph client. */
export interface GraphApiClientOptions {
  http: EnterpriseHttpClient;
  tenant: TenantContext;
  /** Sustained call budget (Graph throttling guidance: ~10 rps steady). */
  callsPerSecond?: number;
  rateModel?: RateLimitModel;
  /** $batch chunk size (≤20). */
  batchSize?: number;
  /** Clock for waits + sleeps. */
  clock?: { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };
}

/** One $batch result keyed by the caller's request id. */
export interface BatchOutcome {
  id: string;
  status: number;
  body: unknown;
  /** ms to wait when this item came back 429 (null when none). */
  retryAfterMs: number | null;
}

/** Result of a delta sync run. */
export interface DeltaResult<T extends Record<string, unknown>> {
  items: T[];
  /** Opaque cursor to persist — resume from here (the deltaLink). */
  deltaLink: string | null;
  /** skiptoken cursor when the run stopped early (page budget). */
  nextLink: string | null;
  pages: number;
}

/** Subscription input for createSubscription. */
export interface CreateSubscriptionInput {
  resource: string;
  notificationUrl: string;
  clientState: string;
  /** Minutes from now the subscription lives (Graph caps most at 4230). */
  ttlMinutes: number;
  changeTypes?: 'created,updated,deleted';
}

/**
 * GraphApiClient — Graph v1.0 request surface. `get/post/patch/delete` are
 * thin helpers; batch(), delta() and the subscription lifecycle are the
 * orchestration logic (unit-tested offline via the scripted client).
 */
export class GraphApiClient {
  readonly http: EnterpriseHttpClient;
  readonly tenant: TenantContext;
  private readonly rateModel?: RateLimitModel;
  private readonly batchSize: number;
  private readonly clock: NonNullable<GraphApiClientOptions['clock']>;

  constructor(opts: GraphApiClientOptions) {
    this.http = opts.http;
    this.tenant = opts.tenant;
    this.rateModel = opts.rateModel;
    this.batchSize = Math.min(20, opts.batchSize ?? 20);
    this.clock = opts.clock ?? { now: Date.now, sleep: (ms, signal) => new Promise((r, reject) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true }); }) };
  }

  /* ---------------- raw requests ---------------- */

  /** GET a Graph path with tenant + optional OBO user. */
  async get<T>(path: string, opts: { query?: EnterpriseHttpRequest['query']; delegatedUser?: EnterpriseHttpRequest['delegatedUser']; consistencyLevel?: 'eventual' | 'session'; signal?: AbortSignal; bucket?: string } = {}): Promise<T> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path,
      query: opts.query,
      tenant: this.tenant,
      delegatedUser: opts.delegatedUser,
      auth: opts.delegatedUser ? 'delegated' : 'app',
      consistencyLevel: opts.consistencyLevel,
      signal: opts.signal,
      bucket: opts.bucket,
    });
    return this.unwrap<T>(res.json);
  }

  /** POST a Graph path. */
  async post<T>(path: string, body: unknown, opts: { delegatedUser?: EnterpriseHttpRequest['delegatedUser']; consistencyLevel?: 'eventual' | 'session'; signal?: AbortSignal; bucket?: string; contentType?: string; rawBody?: string } = {}): Promise<T> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path,
      tenant: this.tenant,
      delegatedUser: opts.delegatedUser,
      auth: opts.delegatedUser ? 'delegated' : 'app',
      consistencyLevel: opts.consistencyLevel,
      body: opts.rawBody !== undefined ? undefined : body,
      rawBody: opts.rawBody,
      contentType: opts.contentType,
      signal: opts.signal,
      bucket: opts.bucket,
    });
    return this.unwrap<T>(res.json);
  }

  /** PATCH a Graph path. */
  async patch<T>(path: string, body: unknown, opts: { delegatedUser?: EnterpriseHttpRequest['delegatedUser']; signal?: AbortSignal; bucket?: string } = {}): Promise<T> {
    const res = await this.http.request<unknown>({
      method: 'PATCH',
      path,
      body,
      tenant: this.tenant,
      delegatedUser: opts.delegatedUser,
      auth: opts.delegatedUser ? 'delegated' : 'app',
      signal: opts.signal,
      bucket: opts.bucket,
    });
    return this.unwrap<T>(res.json);
  }

  /** DELETE a Graph path (204 → null). */
  async delete(path: string, opts: { delegatedUser?: EnterpriseHttpRequest['delegatedUser']; signal?: AbortSignal; bucket?: string } = {}): Promise<void> {
    await this.http.request<unknown>({
      method: 'DELETE',
      path,
      tenant: this.tenant,
      delegatedUser: opts.delegatedUser,
      auth: opts.delegatedUser ? 'delegated' : 'app',
      signal: opts.signal,
      bucket: opts.bucket,
    });
  }

  /** Unwrap a response body: Graph errors arrive as HTTP status via the client. */
  private unwrap<T>(json: unknown): T {
    return (json ?? null) as T;
  }

  /* ---------------- $batch orchestration ---------------- */

  /**
   * $batch orchestration (Graph JSON batching, up to 20 requests per call):
   * chunks the items, POSTs /$batch, then retries any sub-requests that came
   * back 429/503 after their Retry-After, preserving caller ids. Fails a
   * sub-request only when a retry exhausts.
   */
  async batch(requests: readonly GraphBatchRequestItem[], opts: { signal?: AbortSignal; maxRetries?: number } = {}): Promise<Map<string, BatchOutcome>> {
    const out = new Map<string, BatchOutcome>();
    let pending = [...requests];
    const maxRetries = opts.maxRetries ?? 3;
    for (let attempt = 0; attempt <= maxRetries && pending.length > 0; attempt++) {
      const chunks: GraphBatchRequestItem[][] = [];
      for (let i = 0; i < pending.length; i += this.batchSize) {
        chunks.push(pending.slice(i, i + this.batchSize));
      }
      const failed: GraphBatchRequestItem[] = [];
      for (const chunk of chunks) {
        const envelope = {
          requests: chunk.map((r, index) => ({
            id: r.id,
            method: r.method,
            url: r.url,
            headers: { ...(r.headers ?? {}), ...(index === 0 ? { 'Accept-Encoding': 'identity' } : {}) },
            ...(r.body !== undefined ? { body: r.body } : {}),
          })),
        };
        const raw = await this.http.request<unknown>({
          method: 'POST',
          path: '/$batch',
          body: envelope,
          tenant: this.tenant,
          bucket: 'msgraph:$batch',
          signal: opts.signal,
        });
        if (raw.json === null) {
          throw new ConnectorValidationError('msgraph $batch returned an empty body', 'msgraph', [{ path: 'responses', message: 'empty batch body' }]);
        }
        const parsed = parseGraphPayload(GraphBatchResponseSchema, raw.json, '$batch response');
        for (const item of this.parseBatchItems(parsed)) {
          if ((item.status === 429 || item.status === 503) && attempt < maxRetries) {
            const source = pending.find((p) => p.id === item.id);
            if (source) {
              failed.push(source);
              out.set(item.id, { id: item.id, status: item.status, body: item.body, retryAfterMs: this.retryAfterMs(item) });
              continue;
            }
          }
          out.set(item.id, { id: item.id, status: item.status, body: item.body, retryAfterMs: null });
        }
      }
      if (failed.length === 0) {
        pending = [];
        break;
      }
      // honor the largest Retry-After among failed sub-requests
      const wait = failed
        .map((f) => out.get(f.id)?.retryAfterMs ?? 1_000)
        .reduce((a, b) => Math.max(a, b), 1_000);
      await this.clock.sleep(Math.min(wait, 30_000), opts.signal);
      pending = failed;
    }
    return out;
  }

  private parseBatchItems(parsed: GraphBatchResponse): GraphBatchResponseItem[] {
    return parsed.responses.map((r) => parseGraphPayload(GraphBatchResponseItemSchema, r, '$batch item'));
  }

  private retryAfterMs(item: GraphBatchResponseItem): number {
    const raw = item.headers?.['Retry-After'] ?? item.headers?.['retry-after'];
    if (raw === undefined) return 1_000;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n * 1000 : 1_000;
  }

  /* ---------------- delta queries ---------------- */

  /**
   * Delta sync: fetch the first page from `resource` (or resume from
   * `deltaLink`), follow @odata.nextLink until @odata.deltaLink or the page
   * budget is exhausted. The returned deltaLink is the resume cursor.
   */
  async delta<T extends Record<string, unknown>>(
    resource: string,
    opts: { resumeDeltaLink?: string | null; maxPages?: number; signal?: AbortSignal; delegatedUser?: EnterpriseHttpRequest['delegatedUser'] },
  ): Promise<DeltaResult<T>> {
    const maxPages = opts.maxPages ?? 10;
    const items: T[] = [];
    let nextUrl: string | null = opts.resumeDeltaLink ?? null;
    let deltaLink: string | null = null;
    let pages = 0;
    do {
      const path = nextUrl === null ? resource : this.relativePath(nextUrl);
      const page = parseGraphPayload(GraphDeltaPageSchema, await this.get<unknown>(path, { signal: opts.signal, delegatedUser: opts.delegatedUser }), 'delta page');
      pages++;
      items.push(...(page.value as T[]));
      nextUrl = page['@odata.nextLink'];
      deltaLink = page['@odata.deltaLink'];
    } while (nextUrl !== null && pages < maxPages);
    return { items, deltaLink, nextLink: nextUrl, pages };
  }

  /** Strip the Graph base from an absolute @odata link → client-relative path. */
  private relativePath(url: string): string {
    const marker = '/v1.0/';
    const i = url.indexOf(marker);
    if (i >= 0) return url.slice(i + marker.length - 1);
    const j = url.indexOf('/beta/');
    if (j >= 0) return url.slice(j + '/beta'.length);
    // already relative
    return url.startsWith('/') ? url : `/${url}`;
  }

  /* ---------------- change-notification subscriptions ---------------- */

  /** Create a webhook subscription. */
  async createSubscription(input: CreateSubscriptionInput, signal?: AbortSignal): Promise<GraphSubscription> {
    const expirationDateTime = new Date(this.clock.now() + input.ttlMinutes * 60_000).toISOString();
    const body = {
      changeType: input.changeTypes ?? 'created,updated,deleted',
      notificationUrl: input.notificationUrl,
      resource: input.resource,
      expirationDateTime,
      clientState: input.clientState,
    };
    const raw = await this.http.request<unknown>({
      method: 'POST',
      path: '/subscriptions',
      body,
      tenant: this.tenant,
      bucket: 'msgraph:subscriptions',
      signal,
    });
    return parseGraphPayload(GraphSubscriptionSchema, raw.json, 'subscription');
  }

  /** Renew a subscription by id (Graph has no extend — PATCH new expiry). */
  async renewSubscription(id: string, ttlMinutes: number, signal?: AbortSignal): Promise<GraphSubscription> {
    const expirationDateTime = new Date(this.clock.now() + ttlMinutes * 60_000).toISOString();
    const raw = await this.http.request<unknown>({
      method: 'PATCH',
      path: `/subscriptions/${encodeURIComponent(id)}`,
      body: { expirationDateTime },
      tenant: this.tenant,
      bucket: 'msgraph:subscriptions',
      signal,
    });
    return parseGraphPayload(GraphSubscriptionSchema, raw.json, 'subscription renew');
  }

  /** Delete a subscription. */
  async deleteSubscription(id: string, signal?: AbortSignal): Promise<void> {
    await this.delete(`/subscriptions/${encodeURIComponent(id)}`, { signal, bucket: 'msgraph:subscriptions' });
  }

  /** List active subscriptions (reconcile after restarts). */
  async listSubscriptions(signal?: AbortSignal): Promise<GraphSubscription[]> {
    const raw = await this.get<{ value?: unknown[] }>('/subscriptions', { signal });
    const items = Array.isArray(raw.value) ? raw.value : [];
    return items.map((i) => parseGraphPayload(GraphSubscriptionSchema, i, 'subscription list item'));
  }

  /**
   * Webhook validation handshake: Graph POSTs to the notificationUrl with a
   * `validationToken` query param; the endpoint must reply 200 with the raw
   * token as the body within 10 seconds. This returns exactly that body.
   */
  handleValidationRequest(query: Readonly<Record<string, string>>): { status: number; body: string; ok: boolean } {
    const token = query['validationToken'];
    if (token === undefined || token.length === 0) {
      return { status: 400, body: 'missing validationToken', ok: false };
    }
    // Plain-text response — the token itself, unquoted, unmodified.
    return { status: 200, body: token, ok: true };
  }

  /** Raise a typed error when a $batch item failed (helper for callers). */
  static batchItemError(item: BatchOutcome, what: string): ConnectorPlatformError {
    return new ConnectorPlatformError(`msgraph $batch item '${item.id}' (${what}) failed with ${item.status}`, 'msgraph', {
      status: item.status,
      details: { id: item.id },
    });
  }

  /** The rate model (health + budget checks upstream). */
  get limits(): RateLimitModel | undefined {
    return this.rateModel;
  }
}
