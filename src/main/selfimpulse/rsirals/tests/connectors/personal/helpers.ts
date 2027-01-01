/**
 * Shared offline harness for the personal messaging-connector specs: a
 * scripted fake PlatformClient (with the REAL error mapping the fetch client
 * applies: 429 → ConnectorRateLimitError, non-2xx → ConnectorPlatformError),
 * an auto-playing scripted socket dialer for the websocket platforms (Slack
 * Socket Mode, Discord gateway), a recording safety bundle (REAL PolicyEngine
 * + REAL hash-chained audit log + core EventBus) and per-platform connector
 * context builders. Every spec runs fully offline against these ports
 * (connectors conventions: SDK-free domain logic, mockable Client ports).
 */
import type { PlatformClient, PlatformHttpRequest, PlatformHttpResponse } from '../../../src/connectors/personal/platform-client.js';
import { ManualClock } from '../../../src/connectors/personal/connector-base.js';
import type { ConnectorContext, ConnectorEvent, AuthProvider } from '../../../src/connectors/core/ports.js';
import { BotTokenProvider } from '../../../src/connectors/core/auth/bot-token.js';
import { ConnectorPlatformError, ConnectorRateLimitError } from '../../../src/connectors/core/errors/index.js';
import { ScriptedSocket, type ScriptedSocketEvent } from '../../../src/connectors/core/mock-kit/fake-transport.js';
import type { SocketDialer } from '../../../src/connectors/core/connection/transports.js';
import { PolicyEngine } from '../../../src/safety/policy/engine.js';
import type { PolicyDocument } from '../../../src/safety/policy/dsl.js';
import { HashChainedAuditLog, MemoryAppendSink } from '../../../src/safety/audit/audit-log.js';
import { EventBus } from '../../../src/core/eventbus/bus.js';
import { CONNECTOR_TOPICS } from '../../../src/connectors/core/schemas/events.js';

/* ------------------------------------------------------------------ */
/* Timing                                                              */
/* ------------------------------------------------------------------ */

/**
 * Yield the event loop so async transport/queue machinery can progress. Each
 * tick alternates setImmediate (check phase) with a real setTimeout(0) (timers
 * phase) so zero-delay timers scheduled by transports/ScriptedSocket plays get
 * their turn — setImmediate-only loops can burn dozens of rounds inside the
 * same millisecond without timers ever firing.
 */
export async function flush(ticks = 10): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** Poll until `predicate` holds (bounded tick budget; throws when never met). */
export async function waitFor(predicate: () => boolean, ticks = 500): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  if (!predicate()) throw new Error('waitFor: condition never became true');
}

/** Deterministic clock seeded at a fixed instant. */
export function testClock(base = 1_700_000_000_000): ManualClock {
  return new ManualClock(base);
}

/* ------------------------------------------------------------------ */
/* FakePlatformClient                                                  */
/* ------------------------------------------------------------------ */

/** One scripted HTTP response. */
export interface ScriptedResponse {
  status?: number;
  headers?: Record<string, string>;
  json: unknown;
}

/** A registered route: method + path matcher + responder. */
export interface FakeRoute {
  method: PlatformHttpRequest['method'];
  /** Exact path or `path*` for prefix matching. */
  match: string;
  respond: (req: PlatformHttpRequest, nth: number) => ScriptedResponse | Promise<ScriptedResponse>;
}

/** One recorded fake request (body parsed when JSON-able). */
export interface RecordedRequest {
  method: string;
  path: string;
  query: Readonly<Record<string, string | number | boolean | undefined>>;
  body: unknown;
  bucket?: string;
}

/**
 * FakePlatformClient — scripted platform HTTP without network. Routes are
 * registered with `route(method, '/path' | '/path*', responder)`; unmatched
 * requests fail with a 404 platform error (fail-closed). 429 responses are
 * translated exactly like the fetch client (ConnectorRateLimitError with
 * Retry-After), other non-2xx responses map to ConnectorPlatformError.
 */
export class FakePlatformClient implements PlatformClient {
  readonly requests: RecordedRequest[] = [];
  private readonly routes: FakeRoute[] = [];
  private readonly callCounts = new Map<string, number>();

  /** Register a route (later registrations win). */
  route(method: FakeRoute['method'], match: string, respond: FakeRoute['respond']): this {
    this.routes.unshift({ method, match, respond });
    return this;
  }

  /** Convenience: static JSON response for a route. */
  stub(method: FakeRoute['method'], match: string, json: unknown, headers?: Record<string, string>): this {
    return this.route(method, match, () => ({ json, headers }));
  }

  async request<T = unknown>(req: PlatformHttpRequest): Promise<PlatformHttpResponse<T>> {
    this.requests.push({
      method: req.method,
      path: req.path,
      query: req.query ?? {},
      body: req.body,
      bucket: req.bucket,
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
        `fake platform rate limited on ${req.method} ${req.path}`,
        'test',
        { retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : 1000, bucket: req.bucket },
      );
    }
    if (status >= 400) {
      const errBody = response.json as { error?: unknown; description?: unknown } | null;
      throw new ConnectorPlatformError(
        `fake platform ${req.method} ${req.path} → ${status}`,
        'test',
        { platformCode: typeof errBody?.error === 'string' ? errBody.error : undefined, status },
      );
    }
    return { status, headers: response.headers ?? {}, json: response.json as T };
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

  private pathMatches(match: string, path: string): boolean {
    if (match.endsWith('*')) return path.startsWith(match.slice(0, -1));
    return match === path;
  }
}

/** Bot API success envelope ({ ok: true, result }). */
export function tgOk<T>(result: T): Record<string, unknown> {
  return { ok: true, result };
}

/* ------------------------------------------------------------------ */
/* Scripted socket dialer (auto-play)                                  */
/* ------------------------------------------------------------------ */

/**
 * Keep client keepalives satisfied on a scripted socket: every outbound
 * heartbeat ping (Slack `{"type":"ping"}` / Discord `{"op":1,...}`) gets the
 * matching server pong (pong frame / HEARTBEAT_ACK op 11) pushed back one
 * macrotask later — without this the ManualClock heartbeat loop marks the
 * connection stale within a few ticks.
 */
export function autoPong(socket: ScriptedSocket): void {
  const send = socket.send.bind(socket);
  socket.send = (data: string): void => {
    send(data);
    let reply: string | null = null;
    try {
      const parsed = JSON.parse(data) as { type?: string; op?: number };
      if (parsed.type === 'ping') reply = JSON.stringify({ type: 'pong', envelope_id: null });
      else if (parsed.op === 1) reply = JSON.stringify({ op: 11, t: null, s: null, d: null });
    } catch {
      reply = null; // non-JSON frame: nothing to echo
    }
    if (reply !== null) setTimeout(() => socket.pushMessage(reply), 0);
  };
}

/**
 * Build a dialer that hands out one scripted socket per dial. Each socket's
 * script auto-plays shortly after the transport registers its handlers
 * (scheduled as a macrotask), so `connect()` promises resolve without real
 * timers. Scripts beyond the list fall back to a bare `open` (stay-open).
 * Client heartbeat pings are auto-answered with pongs (see autoPong).
 */
export function scriptedDialer(
  scripts: readonly (readonly ScriptedSocketEvent[])[],
  clock: { now(): number },
  onSocket?: (socket: ScriptedSocket, dialIndex: number) => void,
): { dial: SocketDialer; sockets: ScriptedSocket[] } {
  const sockets: ScriptedSocket[] = [];
  const dial: SocketDialer = async () => {
    const index = sockets.length;
    const script = scripts[index] ?? [{ kind: 'open' }];
    const socket = new ScriptedSocket(script, () => clock.now());
    autoPong(socket);
    sockets.push(socket);
    onSocket?.(socket, index);
    setTimeout(() => void socket.play(() => Promise.resolve()), 0);
    return socket;
  };
  return { dial, sockets };
}

/** A Socket Mode `events_api` frame carrying an Events API callback. */
export function slackEventsApiFrame(envelopeId: string, callback: Record<string, unknown>): string {
  return JSON.stringify({ type: 'events_api', envelope_id: envelopeId, payload: { payload: callback } });
}

/** A Discord gateway frame (op + t + s + d). */
export function discordFrame(op: number, d: unknown, t: string | null = null, s: number | null = null): string {
  return JSON.stringify({ op, t, s, d });
}

/* ------------------------------------------------------------------ */
/* Safety harness (REAL policy engine + audit log + bus)                */
/* ------------------------------------------------------------------ */

/** Allow every connector tool-call action (default harness policy). */
export const ALLOW_ALL_POLICY: PolicyDocument = {
  policyId: 'test-allow-connector-actions',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'allow-connector-actions', description: 'specs allow connector tool calls', effect: 'allow', scope: { kinds: ['tool-call'] }, priority: 10 },
  ],
};

/** Deny every sendMessage-shaped action (policy-blocked specs). */
export const DENY_SENDS_POLICY: PolicyDocument = {
  policyId: 'test-deny-connector-sends',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'deny-sends', description: 'deny every connector send', effect: 'deny', scope: { kinds: ['tool-call'], names: ['connector.*.sendMessage'] }, priority: 20 },
  ],
};

/** Everything a connector's `safety` config record carries. */
export interface SafetyHarness {
  policy: PolicyDocument;
  sink: MemoryAppendSink;
  audit: HashChainedAuditLog;
  bus: EventBus;
  busEvents: Array<{ topic: string; payload: Record<string, unknown> }>;
  now: () => number;
  ports: Record<string, unknown>;
}

/** Build the recording safety bundle wired into a connector's config. */
export function safetyHarness(opts: { policy?: PolicyDocument; now?: () => number } = {}): SafetyHarness {
  const t = 1_700_000_000_000;
  const now = opts.now ?? (() => t);
  const policy = opts.policy ?? ALLOW_ALL_POLICY;
  const sink = new MemoryAppendSink();
  const audit = new HashChainedAuditLog({ secret: 'personal-connector-test-secret', anchorEvery: 10_000 }, sink);
  const bus = new EventBus({ now });
  const busEvents: Array<{ topic: string; payload: Record<string, unknown> }> = [];
  for (const topic of Object.values(CONNECTOR_TOPICS)) {
    bus.subscribe(topic, (env) => {
      busEvents.push({ topic: env.topic, payload: env.payload as Record<string, unknown> });
    });
  }
  return {
    policy,
    sink,
    audit,
    bus,
    busEvents,
    now,
    ports: { policyGate: new PolicyEngine(policy), auditSink: audit, bus },
  };
}

/** Parsed audit lines (JSON) in append order. */
export async function auditLines(safety: SafetyHarness): Promise<Array<Record<string, unknown>>> {
  const raw = await safety.sink.readFrom(0);
  return raw.map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Audit lines for one connector action name. */
export async function auditFor(safety: SafetyHarness, action: string): Promise<Array<Record<string, unknown>>> {
  const lines = await auditLines(safety);
  return lines.filter((line) => {
    const act = line['action'] as { name?: string } | undefined;
    return act?.name === action;
  });
}

/* ------------------------------------------------------------------ */
/* Connector context builder                                           */
/* ------------------------------------------------------------------ */

/** Transport injection record shape every personal connector accepts. */
export interface TransportInjection {
  http?: PlatformClient;
  poll?: (cursor: string | null, signal?: AbortSignal) => Promise<{ events: string[]; cursor: string | null; retryAfterMs?: number }>;
  dial?: SocketDialer;
  clock?: ManualClock;
  download?: (url: string, signal?: AbortSignal) => Promise<Uint8Array>;
}

/** Everything the harness threads into a connector under test. */
export interface ConnectorHarness {
  ctx: ConnectorContext;
  auth: AuthProvider;
  events: ConnectorEvent[];
  safety: SafetyHarness;
  clock: ManualClock;
  http: FakePlatformClient;
}

/** Build a ConnectorContext for a personal platform with fake transports. */
export function connectorHarness(
  platform: string,
  config: Record<string, unknown>,
  opts: {
    http?: FakePlatformClient;
    transports?: Omit<TransportInjection, 'http'>;
    safety?: SafetyHarness;
    clock?: ManualClock;
    auth?: AuthProvider;
  } = {},
): ConnectorHarness {
  const clock = opts.clock ?? testClock();
  const safety = opts.safety ?? safetyHarness({ now: clock.now.bind(clock) });
  const http = opts.http ?? new FakePlatformClient();
  const auth =
    opts.auth ??
    new BotTokenProvider({ providerId: `bot:${platform}`, platformId: platform, token: `tok-${platform}` });
  const events: ConnectorEvent[] = [];
  const transports: Record<string, unknown> = { http, clock, ...(opts.transports ?? {}) };
  const ctx: ConnectorContext = {
    instanceId: `${platform}:personal:1`,
    auth,
    config: { ...config, transports, safety: safety.ports },
    emit: (event) => {
      events.push(event);
    },
  };
  return { ctx, auth, events, safety, clock, http };
}

/** Extract `message.received` events collected by a harness. */
export function receivedMessages(events: readonly ConnectorEvent[]): ConnectorEvent[] {
  return events.filter((e) => e.type === 'message.received');
}

/** Extract events of one discriminator type. */
export function eventsOf(events: readonly ConnectorEvent[], type: ConnectorEvent['type']): ConnectorEvent[] {
  return events.filter((e) => e.type === type);
}
