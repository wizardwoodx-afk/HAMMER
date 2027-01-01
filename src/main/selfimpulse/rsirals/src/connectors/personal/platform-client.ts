/**
 * Shared PlatformClient port for the personal connector suite: every platform
 * HTTP call (Slack Web API, Discord REST, Telegram Bot API, WhatsApp bridge,
 * Matrix CS API) is issued through this port so domain logic never touches
 * `fetch` directly. The real implementation wraps global `fetch` with auth
 * header injection, rate-limit header folding into the core RateLimitModel,
 * and typed error mapping (connectors conventions §rate-limit); tests inject
 * the scripted fake from tests/connectors/personal/helpers.ts.
 */
import type { AuthProvider } from '../core/ports.js';
import { ConnectorPlatformError, ConnectorRateLimitError, toConnectorError } from '../core/errors/index.js';
import { RateLimitModel } from '../core/ratelimits/model.js';

/* ------------------------------------------------------------------ */
/* The port                                                            */
/* ------------------------------------------------------------------ */

/** One platform HTTP request (JSON bodies only — chat APIs are JSON). */
export interface PlatformHttpRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Path relative to the client's apiBase, always starting with '/'. */
  path: string;
  /** Query params (undefined values are skipped). */
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** Extra headers (auth is injected by the client itself). */
  headers?: Readonly<Record<string, string>>;
  /** JSON-serializable body (sent as application/json). */
  body?: unknown;
  signal?: AbortSignal;
  /** Rate-limit bucket key for local admission (default: route key). */
  bucket?: string;
}

/** One platform HTTP response. */
export interface PlatformHttpResponse<T = unknown> {
  status: number;
  /** Lower-cased header map. */
  headers: Record<string, string>;
  /** Parsed JSON body (null when the body was empty / not JSON). */
  json: T | null;
}

/**
 * PlatformClient — the HTTP transport port. Implementations MUST fold
 * rate-limit headers into the shared RateLimitModel and translate non-2xx
 * responses into the connector error hierarchy.
 */
export interface PlatformClient {
  request<T = unknown>(req: PlatformHttpRequest): Promise<PlatformHttpResponse<T>>;
}

/** Options for the fetch-backed implementation. */
export interface FetchPlatformClientOptions {
  /** e.g. 'https://slack.com/api' — no trailing slash. */
  apiBase: string;
  platform: string;
  /** Header-building strategy per token type (Bearer, Bot, ...). */
  authHeader?: (accessToken: string) => { name: string; value: string };
  /** Shared rate-limit model (headers are folded in on every response; the
   * model's platform preset selects the header parsing style). */
  rateModel?: RateLimitModel;
  /** Injected fetch (default globalThis.fetch; tests never use this impl). */
  fetchFn?: typeof fetch;
  /** Optional auth provider: token acquired per request (never cached here). */
  auth?: AuthProvider;
  /** Extra static headers. */
  defaultHeaders?: Readonly<Record<string, string>>;
}

/** Response header names that carry rate-limit signal. */
const RATE_LIMIT_HEADER_HINTS = [
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-reset-after',
  'x-ratelimit-bucket',
  'x-accepted-usage-tier',
  'x-telegram-retry-after',
];

/**
 * FetchPlatformClient — the production implementation. Serializes JSON,
 * injects the auth header, lower-cases response headers, folds rate-limit
 * headers into the model, and maps failures:
 *   429 → ConnectorRateLimitError (with server-provided wait)
 *   other non-2xx with a JSON `error`-shaped body → ConnectorPlatformError
 *   network failures → toConnectorError (transport)
 */
export class FetchPlatformClient implements PlatformClient {
  private readonly opts: Required<Pick<FetchPlatformClientOptions, 'apiBase' | 'platform'>> &
    Omit<FetchPlatformClientOptions, 'apiBase' | 'platform'>;

  constructor(opts: FetchPlatformClientOptions) {
    this.opts = opts;
  }

  async request<T = unknown>(req: PlatformHttpRequest): Promise<PlatformHttpResponse<T>> {
    const url = new URL(`${this.opts.apiBase}${req.path}`);
    for (const [k, v] of Object.entries(req.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { accept: 'application/json', ...(this.opts.defaultHeaders ?? {}) };
    for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = v;

    if (this.opts.auth) {
      const bundle = await this.opts.auth.acquire(req.signal);
      const strategy = this.opts.authHeader ?? ((t) => ({ name: 'authorization', value: `Bearer ${t}` }));
      const { name, value } = strategy(bundle.accessToken);
      headers[name.toLowerCase()] = value;
    }
    if (req.body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await (this.opts.fetchFn ?? fetch)(url, {
        method: req.method,
        headers,
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        signal: req.signal,
      });
    } catch (e) {
      throw toConnectorError(e, this.opts.platform);
    }

    const flatHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      flatHeaders[key.toLowerCase()] = value;
    });
    this.maybeFoldRateHeaders(flatHeaders, req);

    let json: unknown = null;
    const text = await response.text();
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null; // non-JSON body (media bytes etc.) — callers use fetchRaw
      }
    }

    if (response.status === 429) {
      throw this.opts.rateModel
        ? this.opts.rateModel.registerRateLimitHit(flatHeaders, req.bucket ?? routeKey(req))
        : new ConnectorRateLimitError(
            `${this.opts.platform} rate limited on ${req.method} ${req.path}`,
            this.opts.platform,
            { bucket: req.bucket },
          );
    }
    if (!response.ok) {
      const errBody = json as { error?: unknown; message?: unknown; description?: unknown } | null;
      const platformCode = typeof errBody?.error === 'string' ? errBody.error : typeof errBody?.message === 'string' ? errBody.message : undefined;
      const description = typeof errBody?.description === 'string' ? errBody.description : undefined;
      throw new ConnectorPlatformError(
        `${this.opts.platform} ${req.method} ${req.path} → ${response.status}${description ? `: ${description}` : ''}`,
        this.opts.platform,
        { platformCode, status: response.status },
      );
    }
    return { status: response.status, headers: flatHeaders, json: json as T | null };
  }

  /** Fold headers into the model when any rate-limit header is present. */
  private maybeFoldRateHeaders(headers: Record<string, string>, req: PlatformHttpRequest): void {
    if (!this.opts.rateModel) return;
    const carries = Object.keys(headers).some((k) => RATE_LIMIT_HEADER_HINTS.includes(k));
    if (carries) {
      this.opts.rateModel.update(headers, req.bucket ?? routeKey(req));
    }
  }
}

/** Stable bucket key per route (method + first path segment). */
export function routeKey(req: PlatformHttpRequest): string {
  const first = req.path.split('/').filter((p) => p.length > 0)[0] ?? 'root';
  return `${req.method.toLowerCase()}:${first}`;
}

/* ------------------------------------------------------------------ */
/* Safety port extraction (config → ConnectorSafetyBridge wiring)      */
/* ------------------------------------------------------------------ */

import type { PiiScanPort, SafetyPolicyGate, AuditSinkPort } from '../core/safety-bridge/bridge.js';
import type { EventBus } from '../../core/eventbus/bus.js';

/**
 * Safety ports handed to a personal connector via its config record. The
 * registry config is `Record<string, unknown>` (JSON-ish), so ports arrive
 * under the `safety` key and are runtime-checked here — never `any`-cast.
 */
export interface SafetyPorts {
  policyGate?: SafetyPolicyGate;
  auditSink?: AuditSinkPort;
  piiScan?: PiiScanPort;
  bus?: EventBus;
  /** Actor label for audit events (default 'connector:<platform>'). */
  actorId?: string;
}

/** Duck-typed extraction of the safety ports (functions checked by shape). */
export function extractSafetyPorts(raw: unknown): SafetyPorts {
  if (raw === null || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: SafetyPorts = {};
  const gate = rec['policyGate'];
  if (gate !== null && gate !== undefined && typeof gate === 'object' && typeof (gate as Record<string, unknown>)['evaluate'] === 'function') {
    out.policyGate = gate as SafetyPolicyGate;
  }
  const sink = rec['auditSink'];
  if (sink !== null && sink !== undefined && typeof sink === 'object' && typeof (sink as Record<string, unknown>)['append'] === 'function') {
    out.auditSink = sink as AuditSinkPort;
  }
  const pii = rec['piiScan'];
  if (pii !== null && pii !== undefined && typeof pii === 'object' && typeof (pii as Record<string, unknown>)['detect'] === 'function') {
    out.piiScan = pii as PiiScanPort;
  }
  const bus = rec['bus'];
  if (bus !== null && bus !== undefined && typeof bus === 'object' && typeof (bus as Record<string, unknown>)['publish'] === 'function') {
    out.bus = bus as EventBus;
  }
  if (typeof rec['actorId'] === 'string' && rec['actorId'].length > 0) {
    out.actorId = rec['actorId'];
  }
  return out;
}

/** Build the query-string part of a request URL (helper for raw downloads). */
export function buildQueryString(query: Readonly<Record<string, string | number | boolean | undefined>>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined) params.set(k, String(v));
  }
  const s = params.toString();
  return s.length > 0 ? `?${s}` : '';
}
