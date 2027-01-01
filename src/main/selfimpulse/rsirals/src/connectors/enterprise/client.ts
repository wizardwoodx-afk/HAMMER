/**
 * Enterprise HTTP client port (connectors conventions): every enterprise
 * platform call goes through this tenant-aware port — auth token injection
 * (app-only vs OBO user-delegated), data-residency endpoint routing, Graph
 * consistency-level headers, rate-limit header folding, and the typed error
 * mapping (429 → ConnectorRateLimitError, non-2xx → ConnectorPlatformError).
 * Domain logic stays SDK-free; tests drive the scripted fake (mock-kit style).
 */
import type { AuthProvider, OnBehalfOfUser } from '../core/ports.js';
import {
  ConnectorPlatformError,
  ConnectorRateLimitError,
  toConnectorError,
} from '../core/errors/index.js';
import { RateLimitModel } from '../core/ratelimits/model.js';
import type { EndpointRegistry, TenantContext } from './tenant.js';
import { resolveEndpoint } from './tenant.js';

/* ------------------------------------------------------------------ */
/* The port                                                            */
/* ------------------------------------------------------------------ */

/** Auth strategy for a single enterprise request. */
export type EnterpriseAuthMode =
  /** Provider.acquire() — app-only / client-credentials / installation token. */
  | 'app'
  /** Provider.onBehalfOf(user) — OBO user-delegated (requires delegatedUser). */
  | 'delegated'
  /** No Authorization header (webhook verification, public endpoints). */
  | 'none';

/** One enterprise platform HTTP request. */
export interface EnterpriseHttpRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Path relative to the resolved base, always starting with '/'. */
  path: string;
  /** Absolute URL override (upload sessions, resumable endpoints) — skips base resolution. */
  absoluteUrl?: string;
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  headers?: Readonly<Record<string, string>>;
  /** JSON body (sent as application/json) or raw body when `rawBody` is set. */
  body?: unknown;
  /** Raw (pre-serialized) body — used for MIME sends + webhook signatures. */
  rawBody?: string;
  signal?: AbortSignal;
  /** Rate-limit bucket key for local admission. */
  bucket?: string;
  /** Tenant routing: residency-pinned base + audit stamping upstream. */
  tenant?: TenantContext;
  /** Auth strategy (default: 'app' when a provider is configured). */
  auth?: EnterpriseAuthMode;
  /** OBO user for 'delegated' requests. */
  delegatedUser?: OnBehalfOfUser;
  /** Microsoft Graph ConsistencyLevel header (advanced queries need 'eventual'). */
  consistencyLevel?: 'eventual' | 'session';
  /** Content type override (default application/json; rawBody sends use text/plain unless set). */
  contentType?: string;
}

/** One enterprise platform HTTP response. */
export interface EnterpriseHttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string>;
  json: T | null;
  /** Raw body text (populated when JSON parsing failed or body was non-JSON). */
  text: string;
  /** Host actually hit (residency assertions + policy evaluation). */
  host: string;
}

/**
 * EnterpriseHttpClient — the HTTP transport port for the enterprise suite.
 * Implementations MUST fold rate-limit headers into the shared model.
 */
export interface EnterpriseHttpClient {
  request<T = unknown>(req: EnterpriseHttpRequest): Promise<EnterpriseHttpResponse<T>>;
  /** Binary/text download (media, exports, Bulk 2.0 result sets). */
  download(req: Omit<EnterpriseHttpRequest, 'body' | 'rawBody'>): Promise<{ status: number; headers: Record<string, string>; bytes: Uint8Array; host: string }>;
}

/* ------------------------------------------------------------------ */
/* Fetch-backed implementation                                         */
/* ------------------------------------------------------------------ */

/** Options for the production client. */
export interface FetchEnterpriseClientOptions {
  platform: string;
  /** Default + residency-pinned API bases. */
  endpoints: EndpointRegistry;
  /** Auth provider (optional — 'none'-only clients skip it, e.g. webhooks). */
  auth?: AuthProvider;
  /** Bearer header builder (default: `Bearer <token>`). */
  authHeader?: (accessToken: string) => { name: string; value: string };
  rateModel?: RateLimitModel;
  fetchFn?: typeof fetch;
  defaultHeaders?: Readonly<Record<string, string>>;
}

/** Header names carrying rate-limit signal (union of enterprise suites). */
const RATE_LIMIT_HEADER_HINTS = [
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-reset-after',
  'x-ratelimit-bucket',
  'x-ratelimit-used',
  'x-hubspot-ratelimit-daily',
  'x-hubspot-ratelimit-interval-ms',
  'sforce-limit-info',
  'x-msedge-ref',
];

/**
 * FetchEnterpriseClient — production implementation: per-request tenant
 * endpoint resolution, app/OBO token injection, consistency-level header,
 * rate folding, typed error mapping. Never logs tokens (headers stay local).
 */
export class FetchEnterpriseClient implements EnterpriseHttpClient {
  private readonly opts: FetchEnterpriseClientOptions;

  constructor(opts: FetchEnterpriseClientOptions) {
    this.opts = opts;
  }

  async request<T = unknown>(req: EnterpriseHttpRequest): Promise<EnterpriseHttpResponse<T>> {
    const base = req.tenant ? resolveEndpoint(this.opts.endpoints, req.tenant) : this.opts.endpoints.default;
    const url = req.absoluteUrl !== undefined ? new URL(req.absoluteUrl) : new URL(`${base.replace(/\/$/, '')}${req.path}`);
    for (const [k, v] of Object.entries(req.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { accept: 'application/json', ...(this.opts.defaultHeaders ?? {}) };
    for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = v;
    if (req.consistencyLevel !== undefined) headers['consistencylevel'] = req.consistencyLevel;
    await this.injectAuth(headers, req);
    const body = req.rawBody ?? (req.body === undefined ? undefined : JSON.stringify(req.body));
    if (body !== undefined) {
      headers['content-type'] = req.contentType ?? (req.rawBody !== undefined ? 'text/plain' : 'application/json');
    }

    let response: Response;
    try {
      response = await (this.opts.fetchFn ?? fetch)(url, {
        method: req.method,
        headers,
        body,
        signal: req.signal,
      });
    } catch (e) {
      throw toConnectorError(e, this.opts.platform);
    }
    const flatHeaders = flattenHeaders(response.headers);
    this.maybeFoldRateHeaders(flatHeaders, req);
    const text = await response.text();
    let json: unknown = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (response.status === 429) {
      throw this.rateError(flatHeaders, req, `${this.opts.platform} rate limited on ${req.method} ${req.path}`);
    }
    if (!response.ok) {
      const errBody = json as { error?: unknown; message?: unknown; error_description?: unknown; errorCode?: unknown } | null;
      const platformCode =
        typeof errBody?.error === 'string' ? errBody.error
        : typeof errBody?.errorCode === 'string' ? errBody.errorCode
        : typeof errBody?.message === 'string' ? errBody.message
        : undefined;
      const description = typeof errBody?.error_description === 'string' ? errBody.error_description : undefined;
      throw new ConnectorPlatformError(
        `${this.opts.platform} ${req.method} ${req.path} → ${response.status}${description ? `: ${description}` : ''}`,
        this.opts.platform,
        { platformCode, status: response.status, details: description !== undefined ? { description } : {} },
      );
    }
    return { status: response.status, headers: flatHeaders, json: json as T | null, text, host: url.host };
  }

  async download(req: Omit<EnterpriseHttpRequest, 'body' | 'rawBody'>): Promise<{ status: number; headers: Record<string, string>; bytes: Uint8Array; host: string }> {
    const base = req.tenant ? resolveEndpoint(this.opts.endpoints, req.tenant) : this.opts.endpoints.default;
    const url = req.absoluteUrl !== undefined ? new URL(req.absoluteUrl) : new URL(`${base.replace(/\/$/, '')}${req.path}`);
    for (const [k, v] of Object.entries(req.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { accept: 'application/octet-stream', ...(this.opts.defaultHeaders ?? {}) };
    for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = v;
    await this.injectAuth(headers, req);
    let response: Response;
    try {
      response = await (this.opts.fetchFn ?? fetch)(url, { method: req.method, headers, signal: req.signal });
    } catch (e) {
      throw toConnectorError(e, this.opts.platform);
    }
    const flatHeaders = flattenHeaders(response.headers);
    this.maybeFoldRateHeaders(flatHeaders, req);
    if (!response.ok) {
      throw new ConnectorPlatformError(`${this.opts.platform} download ${req.path} → ${response.status}`, this.opts.platform, { status: response.status });
    }
    return { status: response.status, headers: flatHeaders, bytes: new Uint8Array(await response.arrayBuffer()), host: url.host };
  }

  /** Inject the Authorization header for the request's auth mode. */
  private async injectAuth(headers: Record<string, string>, req: EnterpriseHttpRequest): Promise<void> {
    const mode = req.auth ?? (this.opts.auth ? 'app' : 'none');
    if (mode === 'none' || !this.opts.auth) return;
    let bundle;
    if (mode === 'delegated') {
      if (!req.delegatedUser) {
        throw new ConnectorPlatformError(`delegated request without a user (${req.method} ${req.path})`, this.opts.platform, { status: 400 });
      }
      if (!this.opts.auth.onBehalfOf) {
        throw new ConnectorPlatformError(`auth provider for ${this.opts.platform} cannot act on behalf of users`, this.opts.platform, { platformCode: 'obo_unsupported' });
      }
      bundle = await this.opts.auth.onBehalfOf(req.delegatedUser, req.signal);
    } else {
      bundle = await this.opts.auth.acquire(req.signal);
    }
    const strategy = this.opts.authHeader ?? ((t: string) => ({ name: 'authorization', value: `Bearer ${t}` }));
    const { name, value } = strategy(bundle.accessToken);
    headers[name.toLowerCase()] = value;
  }

  private rateError(headers: Record<string, string>, req: EnterpriseHttpRequest, message: string): ConnectorRateLimitError {
    const retryAfterMs = this.parseRetryAfter(headers, Date.now());
    return this.opts.rateModel
      ? this.opts.rateModel.registerRateLimitHit(headers, req.bucket ?? `${req.method}:${req.path.split('/')[1] ?? 'root'}`)
      : new ConnectorRateLimitError(message, this.opts.platform, { retryAfterMs, bucket: req.bucket });
  }

  private parseRetryAfter(headers: Record<string, string>, nowMs: number): number {
    const raw = headers['retry-after'];
    if (raw === undefined) return 1_000;
    if (/^\d+$/.test(raw)) return parseInt(raw, 10) * 1000;
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? 1_000 : Math.max(0, parsed - nowMs);
  }

  private maybeFoldRateHeaders(headers: Record<string, string>, req: EnterpriseHttpRequest): void {
    if (!this.opts.rateModel) return;
    if (Object.keys(headers).some((k) => RATE_LIMIT_HEADER_HINTS.includes(k))) {
      this.opts.rateModel.update(headers, req.bucket ?? `${req.method}:${req.path.split('/')[1] ?? 'root'}`);
    }
  }
}

function flattenHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}
