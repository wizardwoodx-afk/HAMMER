/**
 * Shared HTTP plumbing for the personal DATA connectors (gmail / gdrive /
 * gcalendar / github / notion): a minimal fetch port + JSON/REST endpoint
 * wrapper that injects OAuth2 bearer tokens from the core AuthProvider, folds
 * rate-limit headers into the core RateLimitModel, maps 429s onto the typed
 * ConnectorRateLimitError, and retries once on 401 after a forced token
 * refresh. Real network I/O stays behind `HttpFetch` so every connector test
 * runs offline against a scripted double (connectors conventions §mockable).
 */
import { ConnectorAuthExpiredError, ConnectorPlatformError } from '../../core/errors/index.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import type { AuthProvider } from '../../core/ports.js';
import type { TokenBundle } from '../../core/schemas/auth.js';

/** One executed HTTP request. */
export interface HttpCall {
  method: string;
  url: string;
  headers?: Record<string, string>;
  /** String bodies are sent as-is; binary bodies are sent raw. */
  body?: string | Uint8Array;
  signal?: AbortSignal;
}

/** One completed HTTP response (body kept raw; callers decode). */
export interface HttpResult {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

/**
 * The fetch port. Implementations perform exactly one HTTP round trip and
 * never throw on HTTP error statuses (network failures still throw).
 */
export type HttpFetch = (call: HttpCall) => Promise<HttpResult>;

/** Decode a response body as UTF-8 text. */
export function bodyToText(body: Uint8Array): string {
  return new TextDecoder('utf-8').decode(body);
}

/** Decode a response body as JSON (throws nothing — returns null on parse failure). */
export function bodyToJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(bodyToText(body)) as unknown;
  } catch {
    return null;
  }
}

/**
 * Real-world HttpFetch over the WHATWG `fetch` global (Node >= 20): exactly
 * one round trip, never throws on HTTP error statuses (network failures still
 * throw). Exported as a plain function (not a class named `call`) so it can be
 * handed directly where `HttpFetch` is expected.
 */
export const fetchHttpFetch: HttpFetch = async (call): Promise<HttpResult> => {
  const res = await fetch(call.url, {
    method: call.method,
    headers: call.headers,
    body: toBodyInit(call.body),
    signal: call.signal,
  });
  const buf = new Uint8Array(await res.arrayBuffer());
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return { status: res.status, headers, body: buf };
};

/**
 * Narrow a request body to `fetch`'s BodyInit. Binary bodies are copied into a
 * fresh ArrayBuffer-backed view first: the port's `Uint8Array` may be backed by
 * a SharedArrayBuffer, which the DOM typings (and some runtimes) reject.
 */
function toBodyInit(body: string | Uint8Array | undefined): BodyInit | undefined {
  if (body === undefined || typeof body === 'string') return body;
  const copy = new Uint8Array(body.byteLength);
  copy.set(body);
  return copy.buffer;
}

/** Callable adapter for object-style doubles (`{ call }`). */
export function asHttpFetch(instance: { call(call: HttpCall): Promise<HttpResult> }): HttpFetch {
  return (call) => instance.call(call);
}

/* ------------------------------------------------------------------ */
/* REST/JSON endpoint wrapper                                          */
/* ------------------------------------------------------------------ */

/** Options for one authenticated JSON call. */
export interface RestCallOptions {
  method?: string;
  /** Path appended to baseUrl (must start with '/'). */
  path: string;
  /** Query parameters (undefined/null values are skipped). */
  query?: Record<string, string | number | boolean | undefined | null>;
  /** JSON request body (objects are serialized; strings sent verbatim). */
  json?: unknown;
  /** Raw body override (wins over `json`). */
  rawBody?: string | Uint8Array;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Rate-limit bucket key for local admission (default 'default'). */
  bucket?: string;
  /** Statuses that resolve (not throw) so callers can branch — e.g. 404 → null. */
  allowStatuses?: readonly number[];
}

/** Parsed REST response: status, headers, and lazily decoded json. */
export interface RestResponse {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  json: unknown;
}

/** RestJsonClient options. */
export interface RestJsonClientOptions {
  platform: string;
  baseUrl: string;
  auth: AuthProvider;
  fetch: HttpFetch;
  /** Extra headers on every call (e.g. Notion-Version). */
  defaultHeaders?: Record<string, string>;
  now?: () => number;
}

/**
 * Authenticated REST/JSON endpoint: bearer-token injection, one 401-retry
 * with forced refresh, rate-limit header folding, and 429 → typed error with
 * Retry-After. Platform clients build their typed methods on top of `req()`.
 */
export class RestJsonClient {
  private readonly model: RateLimitModel;

  constructor(private readonly opts: RestJsonClientOptions) {
    this.model = new RateLimitModel(opts.platform, opts.now ?? Date.now);
  }

  /** Rate-limit model (bucket snapshots for health/telemetry). */
  get limits(): RateLimitModel {
    return this.model;
  }

  /** Execute one authenticated JSON call. */
  async req(options: RestCallOptions, signal?: AbortSignal): Promise<RestResponse> {
    const url = this.buildUrl(options);
    const attempt = async (bundle: TokenBundle): Promise<RestResponse> => {
      const headers: Record<string, string> = {
        authorization: `${bundle.tokenType} ${bundle.accessToken}`,
        accept: 'application/json',
        ...(this.opts.defaultHeaders ?? {}),
        ...(options.headers ?? {}),
      };
      let body: string | Uint8Array | undefined;
      if (options.rawBody !== undefined) {
        body = options.rawBody;
      } else if (options.json !== undefined) {
        body = JSON.stringify(options.json);
        headers['content-type'] = headers['content-type'] ?? 'application/json';
      }
      const result = await this.opts.fetch({
        method: options.method ?? 'GET',
        url,
        headers,
        body,
        signal: options.signal ?? signal,
      });
      this.model.update(result.headers, options.bucket ?? 'default');
      return {
        status: result.status,
        headers: result.headers,
        bodyText: bodyToText(result.body),
        json: bodyToJson(result.body),
      };
    };
    const bundle = await this.opts.auth.acquire(signal);
    let res = await attempt(bundle);
    if (res.status === 401) {
      // token rejected upstream: force one refresh and retry once
      const refreshed = await this.opts.auth.refresh(signal);
      res = await attempt(refreshed);
    }
    if (res.status === 429) {
      // registerRateLimitHit folds the 429 headers (incl. Retry-After) into the
      // model and returns the typed error carrying the wait hint.
      throw this.model.registerRateLimitHit(res.headers, options.bucket ?? 'default');
    }
    const allowed = options.allowStatuses ?? [];
    if (res.status >= 400 && !allowed.includes(res.status)) {
      const platformCode = platformErrorCode(res.json);
      if (res.status === 401) {
        throw new ConnectorAuthExpiredError(`${this.opts.platform} rejected the access token (${res.status})`, this.opts.platform);
      }
      throw new ConnectorPlatformError(
        `${this.opts.platform} ${options.method ?? 'GET'} ${options.path} failed: ${res.status} ${platformCode ?? ''}`.trim(),
        this.opts.platform,
        { status: res.status, platformCode, retryable: res.status >= 500 },
      );
    }
    return res;
  }

  /** Execute one authenticated call returning the RAW response (binary-safe:
   * media downloads, uploads with custom content types). */
  async reqRaw(options: RestCallOptions, signal?: AbortSignal): Promise<HttpResult & { json: unknown }> {
    const result = await this.reqRawInternal(options, signal);
    return { ...result, json: bodyToJson(result.body) };
  }

  /** Internal: auth + one retry on 401, raw result. */
  private async reqRawInternal(options: RestCallOptions, signal?: AbortSignal): Promise<HttpResult> {
    const url = this.buildUrl(options);
    const attempt = async (): Promise<HttpResult> => {
      const bundle = await this.opts.auth.acquire(signal);
      const headers: Record<string, string> = {
        authorization: `${bundle.tokenType} ${bundle.accessToken}`,
        accept: 'application/json',
        ...(this.opts.defaultHeaders ?? {}),
        ...(options.headers ?? {}),
      };
      let body: string | Uint8Array | undefined;
      if (options.rawBody !== undefined) {
        body = options.rawBody;
      } else if (options.json !== undefined) {
        body = JSON.stringify(options.json);
        headers['content-type'] = headers['content-type'] ?? 'application/json';
      }
      const result = await this.opts.fetch({
        method: options.method ?? 'GET',
        url,
        headers,
        body,
        signal: options.signal ?? signal,
      });
      this.model.update(result.headers, options.bucket ?? 'default');
      return result;
    };
    let res = await attempt();
    if (res.status === 401) {
      await this.opts.auth.refresh(signal);
      res = await attempt();
    }
    if (res.status === 429) {
      throw this.model.registerRateLimitHit(res.headers, options.bucket ?? 'default');
    }
    const allowedRaw = options.allowStatuses ?? [];
    if (res.status >= 400 && !allowedRaw.includes(res.status)) {
      const platformCode = platformErrorCode(bodyToJson(res.body));
      throw new ConnectorPlatformError(
        `${this.opts.platform} ${options.method ?? 'GET'} ${options.path} failed: ${res.status} ${platformCode ?? ''}`.trim(),
        this.opts.platform,
        { status: res.status, platformCode, retryable: res.status >= 500 },
      );
    }
    return res;
  }

  /** Build the full URL including query string. */
  private buildUrl(options: RestCallOptions): string {
    const url = new URL(`${this.opts.baseUrl}${options.path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
    return url.toString();
  }
}

/** Extract a platform error code from an error JSON body if present. */
export function platformErrorCode(json: unknown): string | undefined {
  if (json !== null && typeof json === 'object' && 'error' in json) {
    const err = (json as { error: unknown }).error;
    if (typeof err === 'string') return err;
    if (err !== null && typeof err === 'object' && 'message' in err) {
      return String((err as { message: unknown }).message).slice(0, 200);
    }
  }
  if (json !== null && typeof json === 'object' && 'message' in json) {
    return String((json as { message: unknown }).message).slice(0, 200);
  }
  return undefined;
}

/** Convenience: assert a 2xx REST response whose json parsed to an object. */
export function requireJson(res: RestResponse, platform: string, what: string): Record<string, unknown> {
  if (res.json === null || typeof res.json !== 'object' || Array.isArray(res.json)) {
    throw new ConnectorPlatformError(`${platform}: expected JSON object from ${what}`, platform, { status: res.status, retryable: false });
  }
  return res.json as Record<string, unknown>;
}
