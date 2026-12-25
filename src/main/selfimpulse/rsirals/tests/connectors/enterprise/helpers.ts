/**
 * Shared offline harness for the enterprise connector specs: a scripted fake
 * EnterpriseHttpClient (exact FetchEnterpriseClient error mapping — 429 →
 * ConnectorRateLimitError, non-2xx → ConnectorPlatformError), fake token
 * clients for every enterprise auth flow (client-credentials, OBO, DWD,
 * JWT-bearer, refresh grants, GitHub App installations), an HMAC test signer
 * (core JwtSigner port), a recording safety bundle (REAL PolicyEngine +
 * hash-chained audit log + core EventBus) and the deterministic clock. Every
 * enterprise spec runs fully offline against these ports (connectors
 * conventions: SDK-free domain logic, mockable Client ports).
 */
import type {
  EnterpriseHttpRequest,
  EnterpriseHttpResponse,
  EnterpriseHttpClient,
} from '../../../src/connectors/enterprise/client.js';
import {
  ConnectorPlatformError,
  ConnectorRateLimitError,
} from '../../../src/connectors/core/errors/index.js';
import type { JwtSigner } from '../../../src/connectors/core/auth/enterprise.js';
import { hmacSha256 } from '../../../src/core/utils/index.js';
import type { ConnectorContext, ConnectorEvent, AuthProvider } from '../../../src/connectors/core/ports.js';
import { BotTokenProvider } from '../../../src/connectors/core/auth/bot-token.js';
import { PolicyEngine } from '../../../src/safety/policy/engine.js';
import type { PolicyDocument } from '../../../src/safety/policy/dsl.js';
import { HashChainedAuditLog, MemoryAppendSink } from '../../../src/safety/audit/audit-log.js';
import { EventBus } from '../../../src/core/eventbus/bus.js';
import { CONNECTOR_TOPICS } from '../../../src/connectors/core/schemas/events.js';
import type { TenantContext } from '../../../src/connectors/enterprise/tenant.js';

/* ------------------------------------------------------------------ */
/* Timing                                                              */
/* ------------------------------------------------------------------ */

/** Deterministic clock with manual advance + immediate sleeps. */
export class ManualClock {
  private t = 1_700_000_000_000;
  /** Bound now (safe to hand to bridges/clients as a bare function). */
  readonly now = (): number => this.t;
  constructor(base = 1_700_000_000_000) {
    this.t = base;
  }
  advance(ms: number): void {
    this.t += ms;
  }
  set(ms: number): void {
    this.t = ms;
  }
  readonly sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(new Error('aborted'));
    this.t += ms;
    return new Promise((resolve) => setTimeout(resolve, 0));
  };
}

/** Yield the event loop so async machinery (poll loops, fanouts) progresses. */
export async function flush(ticks = 8): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/* ------------------------------------------------------------------ */
/* FakeEnterpriseClient                                                */
/* ------------------------------------------------------------------ */

/** One scripted HTTP response. */
export interface ScriptedResponse {
  status?: number;
  headers?: Record<string, string>;
  json: unknown;
  /** Raw text body override (Bulk CSV results etc.). */
  text?: string;
}

/** A registered route: method + path matcher + responder. */
export interface FakeRoute {
  method: EnterpriseHttpRequest['method'];
  /** Exact path or `path*` for prefix matching. */
  match: string;
  respond: (req: EnterpriseHttpRequest, nth: number) => ScriptedResponse | Promise<ScriptedResponse>;
}

/** One recorded fake request. */
export interface RecordedRequest {
  method: string;
  path: string;
  query: Readonly<Record<string, string | number | boolean | undefined>>;
  body: unknown;
  rawBody: string | undefined;
  headers: Readonly<Record<string, string>>;
  bucket?: string;
  auth: EnterpriseHttpRequest['auth'];
  delegatedUser: EnterpriseHttpRequest['delegatedUser'];
  consistencyLevel: EnterpriseHttpRequest['consistencyLevel'];
  contentType: string | undefined;
}

/**
 * FakeEnterpriseClient — scripted enterprise HTTP without network. Routes
 * register via `route()/stub()`; unmatched requests 404 (fail-closed). The
 * error mapping mirrors FetchEnterpriseClient exactly: 429 →
 * ConnectorRateLimitError (Retry-After honored), non-2xx →
 * ConnectorPlatformError.
 */
export class FakeEnterpriseClient implements EnterpriseHttpClient {
  readonly requests: RecordedRequest[] = [];
  private readonly routes: FakeRoute[] = [];
  private readonly callCounts = new Map<string, number>();

  /** Register a route (later registrations win). */
  route(method: FakeRoute['method'], match: string, respond: FakeRoute['respond']): this {
    this.routes.unshift({ method, match, respond });
    return this;
  }

  /** Convenience: static JSON response. */
  stub(method: FakeRoute['method'], match: string, json: unknown, headers?: Record<string, string>): this {
    return this.route(method, match, () => ({ json, headers }));
  }

  /** Convenience: respond on the Nth call only (stateful sequences). */
  stubSequence(method: FakeRoute['method'], match: string, responses: readonly ScriptedResponse[]): this {
    return this.route(method, match, (_req, nth) => responses[Math.min(nth - 1, responses.length - 1)] ?? { status: 404, json: { error: 'sequence exhausted' } });
  }

  async request<T = unknown>(req: EnterpriseHttpRequest): Promise<EnterpriseHttpResponse<T>> {
    this.requests.push({
      method: req.method,
      path: req.path,
      query: req.query ?? {},
      body: req.body,
      rawBody: req.rawBody,
      headers: req.headers ?? {},
      bucket: req.bucket,
      auth: req.auth,
      delegatedUser: req.delegatedUser,
      consistencyLevel: req.consistencyLevel,
      contentType: req.contentType,
    });
    const key = `${req.method} ${req.path}`;
    const nth = (this.callCounts.get(key) ?? 0) + 1;
    this.callCounts.set(key, nth);
    const responder = this.routes.find((r) => r.method === req.method && this.pathMatches(r.match, req.path));
    const response: ScriptedResponse = responder
      ? await responder.respond(req, nth)
      : { status: 404, json: { error: `no scripted route for ${key}` } };
    const status = response.status ?? 200;
    if (status === 429) {
      const retryAfter = Number(response.headers?.['retry-after'] ?? '1');
      throw new ConnectorRateLimitError(
        `fake enterprise rate limited on ${req.method} ${req.path}`,
        'test',
        { retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : 1_000, bucket: req.bucket },
      );
    }
    if (status >= 400) {
      const errBody = response.json as { error?: unknown; message?: unknown } | null;
      throw new ConnectorPlatformError(
        `fake enterprise ${req.method} ${req.path} → ${status}`,
        'test',
        {
          platformCode: typeof errBody?.error === 'string' ? errBody.error : typeof errBody?.message === 'string' ? errBody.message : undefined,
          status,
          details: response.json as Record<string, unknown>,
        },
      );
    }
    const text = response.text ?? JSON.stringify(response.json);
    return {
      status,
      headers: response.headers ?? {},
      json: (response.text === undefined ? response.json : null) as T | null,
      text,
      host: 'fake.enterprise.test',
    };
  }

  async download(req: Omit<EnterpriseHttpRequest, 'body' | 'rawBody'>): Promise<{ status: number; headers: Record<string, string>; bytes: Uint8Array; host: string }> {
    // absolute downloads (media URLs, Bulk results) route on the URL's pathname
    const path = req.absoluteUrl !== undefined ? new URL(req.absoluteUrl).pathname : req.path;
    const res = await this.request({ ...req, path });
    return { status: res.status, headers: res.headers, bytes: new TextEncoder().encode(res.text), host: res.host };
  }

  /** Requests for a method+path (exact or prefix with `*`). */
  recorded(method: string, match: string): RecordedRequest[] {
    return this.requests.filter((r) => r.method === method && this.pathMatches(match, r.path));
  }

  /** Parsed request bodies for a route. */
  bodies(method: string, match: string): unknown[] {
    return this.recorded(method, match).map((r) => r.body);
  }

  /** How many calls hit a route. */
  callCount(method: string, match: string): number {
    return this.recorded(method, match).length;
  }

  /** The body of the last recorded call for a route (assert helper). */
  lastBody(method: string, match: string): unknown {
    const all = this.bodies(method, match);
    return all.length > 0 ? all[all.length - 1] : undefined;
  }

  private pathMatches(match: string, path: string): boolean {
    const pathOnly = path.split('?')[0]!;
    if (match.includes('*')) {
      // '*' matches any run of non-slash characters (segment wildcard)
      const pattern = match
        .split('*')
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*');
      return new RegExp(`^${pattern}$`).test(pathOnly);
    }
    return match === pathOnly;
  }
}

/* ------------------------------------------------------------------ */
/* Test signer (JwtSigner port, HS256 for offline runs)                */
/* ------------------------------------------------------------------ */

/** HMAC-SHA256 test signer — satisfies the core JwtSigner port. */
export class HmacTestSigner implements JwtSigner {
  readonly algorithm = 'HS256' as const;
  constructor(private readonly secret: string) {}
  sign(data: string): string {
    return hmacSha256(this.secret, data);
  }
}

/* ------------------------------------------------------------------ */
/* Fake token clients (every enterprise grant)                        */
/* ------------------------------------------------------------------ */

/** One recorded token-endpoint call (grant_type + form body). */
export interface RecordedTokenCall {
  url: string;
  body: Record<string, string>;
}

/**
 * FakeTokenClient — records every POST to a token endpoint and answers from
 * a per-grant_type responder map. Defaults return a 1h bearer token.
 */
export class FakeTokenClient {
  readonly calls: RecordedTokenCall[] = [];
  private readonly responders = new Map<string, (body: Record<string, string>, call: number) => unknown>();

  /** Install a responder for a grant_type (default: static token). */
  onGrant(grantType: string, respond: (body: Record<string, string>, call: number) => unknown): this {
    this.responders.set(grantType, respond);
    return this;
  }

  /** The EnterpriseTokenClient port implementation. */
  readonly postToken = async (url: string, body: Record<string, string>, _signal?: AbortSignal): Promise<unknown> => {
    this.calls.push({ url, body });
    const respond = this.responders.get(body['grant_type'] ?? '');
    if (respond === undefined) {
      return { access_token: `token-${this.calls.length}`, token_type: 'Bearer', expires_in: 3600 };
    }
    return respond(body, this.calls.length);
  };

  /** Calls filtered by grant type. */
  callsFor(grantType: string): RecordedTokenCall[] {
    return this.calls.filter((c) => c.body['grant_type'] === grantType);
  }
}

/* ------------------------------------------------------------------ */
/* Safety harness (REAL policy engine + audit log + bus)               */
/* ------------------------------------------------------------------ */

/** Allow every connector tool-call action (default harness policy). */
export const ALLOW_ALL_POLICY: PolicyDocument = {
  policyId: 'test-allow-enterprise-actions',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'allow-connector-actions', description: 'enterprise specs allow connector tool calls', effect: 'allow', scope: { kinds: ['tool-call'] }, priority: 10 },
  ],
};

/** Deny every sendMessage-shaped action (policy-blocked specs). */
export const DENY_SENDS_POLICY: PolicyDocument = {
  policyId: 'test-deny-enterprise-sends',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'deny-sends', description: 'deny every enterprise send', effect: 'deny', scope: { kinds: ['tool-call'], names: ['connector.*.sendMessage', 'connector.*.sendTemplate'] }, priority: 20 },
  ],
};

/** Everything a connector's `safety` config record carries. */
export interface SafetyHarness {
  policy: PolicyDocument;
  sink: MemoryAppendSink;
  audit: HashChainedAuditLog;
  bus: EventBus;
  busEvents: Array<{ topic: string; payload: Record<string, unknown> }>;
  events: ConnectorEvent[];
  clock: ManualClock;
  ports: Record<string, unknown>;
}

/** Build the recording safety bundle wired into a connector's config. */
export function safetyHarness(opts: { policy?: PolicyDocument; clock?: ManualClock } = {}): SafetyHarness {
  const clock = opts.clock ?? new ManualClock();
  const policy = opts.policy ?? ALLOW_ALL_POLICY;
  const sink = new MemoryAppendSink();
  const audit = new HashChainedAuditLog({ secret: 'enterprise-connector-test-secret', anchorEvery: 10_000 }, sink);
  const bus = new EventBus({ now: () => clock.now() });
  const busEvents: Array<{ topic: string; payload: Record<string, unknown> }> = [];
  for (const topic of Object.values(CONNECTOR_TOPICS)) {
    bus.subscribe(topic, (env) => {
      busEvents.push({ topic: env.topic, payload: env.payload as Record<string, unknown> });
    });
  }
  const events: ConnectorEvent[] = [];
  return {
    policy,
    sink,
    audit,
    bus,
    busEvents,
    events,
    clock,
    ports: { policyGate: new PolicyEngine(policy), auditSink: audit, bus, piiScan: new RecordingPiiScan() },
  };
}

/** Recording PII scanner: flags + redacts configured needles. */
export class RecordingPiiScan {
  private readonly needles: readonly string[];
  readonly scanned: string[] = [];
  constructor(needles: readonly string[] = ['sk-SECRET', '4111-1111']) {
    this.needles = needles;
  }
  readonly detect = (text: string): Array<{ category: string; start: number; end: number }> => {
    this.scanned.push(text);
    return this.needles
      .map((needle) => text.indexOf(needle))
      .filter((i) => i >= 0)
      .map((i, idx) => ({ category: `pii-${idx}`, start: i, end: i + 1 }));
  };
  readonly redact = (text: string): { text: string; redacted: number } => {
    let out = text;
    let count = 0;
    for (const needle of this.needles) {
      while (out.includes(needle)) {
        out = out.replace(needle, '[REDACTED]');
        count++;
      }
    }
    return { text: out, redacted: count };
  };
}

/* ------------------------------------------------------------------ */
/* Connector context builder                                           */
/* ------------------------------------------------------------------ */

/** A harness built around one enterprise connector instance. */
export interface ConnectorHarness {
  clock: ManualClock;
  ctx: ConnectorContext;
  events: ConnectorEvent[];
  safety: SafetyHarness;
}

/**
 * Build a ConnectorContext for an enterprise connector: a bot-token auth
 * provider, the recording safety bundle (real policy gate + audit + bus),
 * the injection record (fake http + clock) and the emitting event sink.
 */
export function connectorHarness(
  platform: string,
  config: Record<string, unknown>,
  opts: {
    http?: FakeEnterpriseClient;
    clock?: ManualClock;
    safety?: SafetyHarness;
    auth?: AuthProvider;
    tenant?: TenantContext | Record<string, unknown>;
  } = {},
): ConnectorHarness {
  const clock = opts.clock ?? new ManualClock();
  const safety = opts.safety ?? safetyHarness({ clock });
  const events: ConnectorEvent[] = [];
  const configWithPorts: Record<string, unknown> = {
    ...config,
    ...(opts.tenant !== undefined ? { tenant: opts.tenant } : {}),
    safety: safety.ports,
    transports: {
      ...(typeof config['transports'] === 'object' && config['transports'] !== null ? (config['transports'] as Record<string, unknown>) : {}),
      ...(opts.http !== undefined ? { http: opts.http } : {}),
      clock: clock.now,
    },
  };
  const ctx: ConnectorContext = {
    instanceId: `${platform}:enterprise:1`,
    auth: opts.auth ?? new BotTokenProvider({ providerId: `bot:${platform}`, platformId: platform, token: 'test-token' }),
    config: configWithPorts,
    emit: (event) => {
      events.push(event);
      void event;
    },
  };
  return { clock, ctx, events, safety };
}

/** A tenant context factory for the enterprise specs. */
export function testTenant(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: 'tenant-1',
    workspaceId: 'ws-1',
    dataResidency: 'global',
    policyProfile: 'standard',
    displayName: 'Test Tenant',
    ...overrides,
  };
}
