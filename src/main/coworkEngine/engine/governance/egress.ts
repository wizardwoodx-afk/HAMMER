// Egress control — the prompt-injection exfiltration backstop (Spec §7.6).
/**
 * The egress guard: every network request the ENGINE core makes must pass
 * `checkUrl` first, and the composition root wraps `host.net.fetch` with
 * `guardFetch` so this is enforced mechanically rather than by convention.
 *
 * WHY this exists (Spec §7.6: "egress control blocks exfiltration hosts"):
 * a prompt-injected tool output can convince the model to call `web.fetch`
 * (or any web tool) with attacker-controlled arguments. The permission gate
 * may approve the call (web reads are low-risk READS of the world), and the
 * injection detector may only "warn". The egress guard is the layer that
 * makes exfiltration IMPOSSIBLE regardless: the destination host must be on
 * the allowlist (model providers by default, plus explicitly registered MCP
 * endpoints), and private/local ranges are rejected outright unless the
 * deployment explicitly opts in.
 *
 * Rules enforced by {@link EgressGuard.checkUrl}:
 * 1. the URL must parse (compact RFC-3986-ish parser, no dependency);
 * 2. the scheme must be `http` or `https`;
 * 3. no embedded credentials (`user:pass@host`) — those leak into logs;
 * 4. unless `allowLocalNetwork`, the host must not be loopback/private/
 *    link-local: `localhost`/`*.localhost`, `127.0.0.0/8`, `0.0.0.0`,
 *    `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`,
 *    IPv6 `::1`, `fc00::/7` (unique local), `fe80::/10` (link-local), and
 *    IPv4-mapped IPv6 (`::ffff:a.b.c.d`) which is unwrapped and re-checked;
 * 5. the host (lowercased) must be EXACTLY on the allowlist — subdomains
 *    are not implicitly allowed (`evil.api.z.ai` must not ride on
 *    `api.z.ai`); register subdomains explicitly via {@link EgressGuard.addMcpHost}.
 *
 * Failures return structured `{ok: false, code: "egress_denied", …}` values
 * — never exceptions, never stack traces — because the failure itself is
 * attacker-visible output.
 */

import type { HostNet } from "../host/types";

// ---------------------------------------------------------------------------
// Compact URL parsing
// ---------------------------------------------------------------------------

/** The parsed pieces of a URL the guard cares about. */
export interface ParsedUrl {
  /** Lowercased scheme without `:` (`"https"`). */
  scheme: string;
  /** True when the authority carried `user:pass@` credentials. */
  hasCredentials: boolean;
  /** Lowercased host (brackets stripped for IPv6). */
  host: string;
  /** Explicit port when present (`443`), else null. */
  port: number | null;
  /** Path with query and fragment, starting at `/` (may be empty). */
  path: string;
}

/**
 * Parse a URL into scheme/credentials/host/port/path — a compact
 * implementation covering the engine's needs (no search params, no
 * relative-URL resolution, no `URL` global dependency).
 *
 * Accepts `[IPv6]:port` authorities. Returns null for anything that does not
 * have a `scheme://authority` shape.
 *
 * @param input - the raw URL string
 * @returns the parsed URL, or null when malformed
 * @example
 * ```ts
 * parseUrl("https://api.z.ai:8443/v1/chat?x=1");
 * // { scheme: "https", hasCredentials: false, host: "api.z.ai", port: 8443, path: "/v1/chat?x=1" }
 * parseUrl("http://[::1]:8080/health");
 * // { scheme: "http", hasCredentials: false, host: "::1", port: 8080, path: "/health" }
 * ```
 */
export function parseUrl(input: string): ParsedUrl | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 8192) return null;
  // Control characters and backslashes are refused outright: the WHATWG
  // parser strips tabs/newlines and treats "\" as "/" in special-scheme
  // authorities, so "https://evil.example\@allowed.example/" would be FETCHED
  // from evil.example while this parser saw the authority "@"-split of the
  // whole string (allowed.example). Legitimate http(s) URLs need neither.
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return null;
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(trimmed);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1]!.toLowerCase();
  const rest = trimmed.slice(schemeMatch[0].length);
  // Authority ends at the first `/`, `?`, or `#`.
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const path = authorityEnd === -1 ? "" : rest.slice(authorityEnd);
  if (authority.length === 0) return null;

  // Credentials.
  let hostPort = authority;
  let hasCredentials = false;
  const atSign = authority.lastIndexOf("@");
  if (atSign >= 0) {
    hasCredentials = true;
    hostPort = authority.slice(atSign + 1);
  }

  // IPv6 bracket form. The charset check is deliberately loose (full IPv6
  // grammar validation is unnecessary: anything malformed simply never
  // matches the allowlist, and the local-range checks in isLocalHost cover
  // the forms that matter). Deny-safe by construction.
  if (hostPort.startsWith("[")) {
    const close = hostPort.indexOf("]");
    if (close === -1) return null;
    const host = hostPort.slice(1, close).toLowerCase();
    if (!/^[0-9a-f:.]+$/.test(host) || !host.includes(":")) return null;
    let port: number | null = null;
    const after = hostPort.slice(close + 1);
    if (after.startsWith(":")) {
      const parsed = parsePort(after.slice(1));
      if (parsed === null) return null;
      port = parsed;
    } else if (after.length > 0) {
      return null;
    }
    return { scheme, hasCredentials, host, port, path };
  }

  // Host[:port].
  const colon = hostPort.lastIndexOf(":");
  let host: string;
  let port: number | null = null;
  if (colon >= 0) {
    // A single colon is a port separator; more than one colon in a bare
    // (unbracketed) authority is malformed IPv6 — reject.
    if (hostPort.indexOf(":") !== colon) return null;
    host = hostPort.slice(0, colon).toLowerCase();
    const parsed = parsePort(hostPort.slice(colon + 1));
    if (parsed === null) return null;
    port = parsed;
  } else {
    host = hostPort.toLowerCase();
  }
  if (host.length === 0) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null; // hostname charset (IPv6 must be bracketed)
  return { scheme, hasCredentials, host, port, path };
}

/** Parse a decimal port (1–65535); null when invalid. */
function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const value = Number(text);
  if (value < 1 || value > 65535) return null;
  return value;
}

/**
 * Extract the (lowercased) host from an http(s) URL, or null.
 *
 * Shared with the injection detector (markdown link-host mismatch check).
 *
 * @param url - raw URL text
 * @returns the host, or null when the URL does not parse as http(s)
 */
export function hostFromUrl(url: string): string | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  if (parsed.scheme !== "http" && parsed.scheme !== "https") return null;
  return parsed.host;
}

// ---------------------------------------------------------------------------
// Private-range checks
// ---------------------------------------------------------------------------

/**
 * True when the host is loopback, private, link-local, or unspecified — the
 * ranges an exfiltration attempt would use to reach the local network.
 *
 * @param host - lowercased host (brackets already stripped for IPv6)
 * @returns whether the host is local/private
 * @example
 * ```ts
 * isLocalHost("localhost");     // true
 * isLocalHost("192.168.0.5");   // true
 * isLocalHost("172.31.255.1");  // true
 * isLocalHost("172.32.0.1");    // false (outside 172.16/12)
 * isLocalHost("::ffff:10.0.0.1"); // true (IPv4-mapped, unwrapped)
 * ```
 */
export function isLocalHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) — unwrap and re-check.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
  if (mapped) return isLocalHost(mapped[1]!);
  // Bare IPv6 forms.
  if (host === "::1" || host === "::") return true; // loopback / unspecified
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true; // fc00::/7 unique local
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true; // fe80::/10 link-local
  // Dotted IPv4.
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const octets = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])] as const;
    if (octets.some((o) => o > 255)) return true; // malformed → treat as local (deny-safe)
    const [a, b] = octets;
    if (a === 127) return true; // loopback
    if (a === 0) return true; // unspecified
    if (a === 10) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 169 && b === 254) return true; // link-local (cloud metadata!)
    return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

/** Egress configuration. */
export interface EgressConfig {
  /** Exactly-matched allowed hosts (lowercased; subdomains NOT implied). */
  allowedHosts: string[];
  /** Allow private/loopback/link-local hosts (dev deployments only). */
  allowLocalNetwork: boolean;
}

/** Default model-provider hosts the engine talks to out of the box. */
export const DEFAULT_EGRESS_HOSTS: readonly string[] = [
  "api.anthropic.com",
  "api.openai.com",
  "api.deepseek.com",
  "generativelanguage.googleapis.com",
];

/** The default (deny-most) configuration. */
export function defaultEgressConfig(): EgressConfig {
  return { allowedHosts: [...DEFAULT_EGRESS_HOSTS], allowLocalNetwork: false };
}

/** `checkUrl` outcomes. */
export type EgressCheck =
  | { ok: true; host: string }
  | { ok: false; code: "egress_denied"; reason: string; host: string };

// ---------------------------------------------------------------------------
// Redirect handling
// ---------------------------------------------------------------------------

/** Status codes that carry a redirect. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Hops the guard follows before refusing, so a redirect loop cannot spin. */
const MAX_REDIRECTS = 5;

/** Headers that never ride a redirect onto a different host. */
const SENSITIVE_HEADERS = new Set(["authorization", "cookie", "proxy-authorization", "x-api-key"]);

type HostFetchInit = Parameters<HostNet["fetch"]>[1];

/** Case-insensitive header read (host nets return their own casing). */
function headerValue(headers: Record<string, string> | undefined, name: string): string | null {
  if (!headers) return null;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return null;
}

/**
 * Resolve a `Location` header against the URL that produced it. Handles
 * absolute URLs, scheme-relative (`//host`), root-relative (`/path`),
 * query-only and path-relative forms; null when the input does not parse.
 */
export function resolveRedirectUrl(base: string, location: string): string | null {
  const target = location.trim();
  if (target.length === 0) return null;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(target)) return target;
  const parsed = parseUrl(base);
  if (!parsed) return null;
  const authority = `${parsed.host.includes(":") ? `[${parsed.host}]` : parsed.host}${parsed.port !== null ? `:${parsed.port}` : ""}`;
  const origin = `${parsed.scheme}://${authority}`;
  if (target.startsWith("//")) return `${parsed.scheme}:${target}`;
  if (target.startsWith("/")) return `${origin}${target}`;
  if (target.startsWith("?")) return `${origin}${parsed.path.split("?")[0] ?? ""}${target}`;
  if (target.startsWith("#")) return `${origin}${parsed.path}${target}`;
  const basePath = parsed.path.split("?")[0] ?? "";
  return `${origin}${basePath.slice(0, basePath.lastIndexOf("/") + 1)}${target}`;
}

/**
 * The request for the next hop: a browser-style method switch to GET after
 * 301/302/303 where one applies, and no auth-bearing headers when the host
 * changed (a redirect is the classic credential-forwarding trick).
 */
function redirectInit(status: number, init: HostFetchInit, sameHost: boolean): HostFetchInit {
  if (!init) return init;
  const method = (init.method ?? "GET").toUpperCase();
  const switchToGet =
    status === 303
      ? method !== "HEAD"
      : (status === 301 || status === 302) && method !== "GET" && method !== "HEAD";
  let headers = init.headers;
  if (headers) {
    const kept: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      const lower = key.toLowerCase();
      if (!sameHost && SENSITIVE_HEADERS.has(lower)) continue;
      if (switchToGet && (lower === "content-type" || lower === "content-length")) continue;
      kept[key] = value;
    }
    headers = kept;
  }
  return switchToGet ? { ...init, method: "GET", headers, body: undefined } : { ...init, headers };
}

/**
 * The egress guard. One instance per engine composition; the wrapped fetch
 * (`guardFetch`) plus the dynamic MCP host registry cover all engine traffic.
 */
export class EgressGuard {
  private readonly allowed: Set<string>;
  private allowLocalNetwork: boolean;

  constructor(config: EgressConfig = defaultEgressConfig()) {
    this.allowed = new Set(config.allowedHosts.map((h) => h.toLowerCase().trim()).filter(Boolean));
    this.allowLocalNetwork = config.allowLocalNetwork;
  }

  /**
   * Check a URL against the egress policy.
   *
   * @param url - the raw URL a tool wants to fetch
   * @returns `{ok: true, host}` or a structured denial with reason and host
   * @example
   * ```ts
   * guard.checkUrl("https://api.z.ai/v1");      // { ok: true, host: "api.z.ai" }
   * guard.checkUrl("http://169.254.169.254/");  // { ok: false, code: "egress_denied", … }
   * guard.checkUrl("https://evil.example.com"); // { ok: false, code: "egress_denied", … }
   * ```
   */
  checkUrl(url: string): EgressCheck {
    const parsed = parseUrl(url);
    if (!parsed) {
      return { ok: false, code: "egress_denied", reason: "malformed URL", host: "(unparsed)" };
    }
    if (parsed.scheme !== "http" && parsed.scheme !== "https") {
      return {
        ok: false,
        code: "egress_denied",
        reason: `scheme "${parsed.scheme}" is not allowed (http/https only)`,
        host: parsed.host,
      };
    }
    if (parsed.hasCredentials) {
      return {
        ok: false,
        code: "egress_denied",
        reason: "URL contains embedded credentials (user:pass@host)",
        host: parsed.host,
      };
    }
    if (!this.allowLocalNetwork && isLocalHost(parsed.host)) {
      return {
        ok: false,
        code: "egress_denied",
        reason: "local/private/link-local hosts are blocked (set allowLocalNetwork for dev)",
        host: parsed.host,
      };
    }
    if (!this.allowed.has(parsed.host)) {
      return {
        ok: false,
        code: "egress_denied",
        reason: `host is not on the egress allowlist (${this.allowed.size} hosts registered)`,
        host: parsed.host,
      };
    }
    return { ok: true, host: parsed.host };
  }

  /**
   * Wrap a {@link HostNet} so every fetch passes {@link checkUrl} first.
   *
   * Redirects are followed HERE, never by the host net: each `Location` hop
   * is re-checked against the allowlist before it is fetched, so an
   * allowlisted host cannot bounce the request to a host the allowlist never
   * approved. Auth-bearing headers are dropped when the hop changes host.
   *
   * Denials come back as structured fetch failures (`code: "egress_denied"`)
   * — no exceptions, no stack traces, exactly like other host failures the
   * engine already handles.
   *
   * @param net - the host net port to wrap
   * @returns a guarded HostNet with identical behavior for allowed URLs
   */
  guardFetch(net: HostNet): HostNet {
    return {
      fetch: async (input, init) => {
        let url = input;
        let requestInit = init;
        for (let hop = 0; ; hop += 1) {
          const check = this.checkUrl(url);
          if (!check.ok) {
            return {
              ok: false,
              code: "egress_denied",
              message: `egress denied: ${check.reason} (host: ${check.host})`,
            };
          }
          const response = await net.fetch(url, requestInit);
          if (!response.ok || !REDIRECT_STATUSES.has(response.status)) return response;
          const location = headerValue(response.headers, "location");
          if (!location) return response;
          if (hop >= MAX_REDIRECTS) {
            return {
              ok: false,
              code: "egress_denied",
              message: `egress denied: more than ${MAX_REDIRECTS} redirects`,
            };
          }
          const next = resolveRedirectUrl(url, location);
          if (!next) {
            return {
              ok: false,
              code: "egress_denied",
              message: `egress denied: redirect target could not be resolved (${location})`,
            };
          }
          requestInit = redirectInit(
            response.status,
            requestInit,
            parseUrl(url)?.host === parseUrl(next)?.host
          );
          url = next;
        }
      },
    };
  }

  /**
   * Register an MCP endpoint host dynamically (lowercased, exact-match).
   *
   * Accepts either a bare host or a full URL (host extracted); rejects
   * private hosts when local network is disabled, and hosts with a port
   * (register `host:port` as a single string only when the port is part of
   * your allowlist convention — hosts here never carry ports).
   *
   * @param host - host name or URL of the MCP server
   * @returns true when registered; false when rejected (private, malformed, or unchanged)
   */
  addMcpHost(host: string): boolean {
    const extracted = hostFromUrl(host) ?? host.toLowerCase().trim();
    if (!/^[a-z0-9.-]+$/.test(extracted)) return false;
    if (!this.allowLocalNetwork && isLocalHost(extracted)) return false;
    if (this.allowed.has(extracted)) return false;
    this.allowed.add(extracted);
    return true;
  }

  /**
   * Remove a host from the allowlist.
   *
   * @param host - host (or URL) to remove
   * @returns true when it was present and removed
   */
  removeHost(host: string): boolean {
    const extracted = hostFromUrl(host) ?? host.toLowerCase().trim();
    return this.allowed.delete(extracted);
  }

  /** Whether private/loopback hosts are allowed (diagnostics). */
  get localNetworkAllowed(): boolean {
    return this.allowLocalNetwork;
  }

  /** The current allowlist, sorted (diagnostics and the Security view). */
  listHosts(): string[] {
    return [...this.allowed].sort();
  }

  /** Number of allowed hosts (diagnostics). */
  get hostCount(): number {
    return this.allowed.size;
  }
}
