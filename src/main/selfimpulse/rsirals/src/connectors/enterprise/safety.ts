/**
 * Enterprise safety wiring (connectors conventions): builds ConnectorSafetyBridge
 * instances in 'enterprise' mode with tenant-aware gates. Every connector in
 * the enterprise suite routes EVERY action through this bridge — outbound
 * writes pass the TenantPolicyGate + core PolicyEngine (fail-closed), inbound
 * messages run the PII scan, and everything lands in the hash-chained audit
 * log stamped with the tenant context.
 */
import type { ActorRef } from '../../safety/audit/taxonomy.js';
import type { AuditEventInput } from '../../safety/audit/audit-log.js';
import { ConnectorSafetyBridge } from '../core/safety-bridge/bridge.js';
import type { PiiScanPort, SafetyPolicyGate, AuditSinkPort } from '../core/safety-bridge/bridge.js';
import type { ConnectorContext, EventSubscription } from '../core/ports.js';
import type { ConnectorEvent } from '../core/schemas/events.js';
import type { EventBus } from '../../core/eventbus/bus.js';
import type { TenantContext, EndpointRegistry } from './tenant.js';
import { TenantPolicyGate, tenantAuditStamp } from './tenant.js';

/* ------------------------------------------------------------------ */
/* Enterprise event fanout                                             */
/* ------------------------------------------------------------------ */

type EventHandler = (event: ConnectorEvent) => void | Promise<void>;

/**
 * EnterpriseEventFanout — the enterprise twin of the personal suite's
 * fanout: every ConnectorEvent goes to local `receive()` subscribers first,
 * then the registry's ctx.emit sink. Handler errors are swallowed so one
 * subscriber can never break the others.
 */
export class EnterpriseEventFanout {
  private readonly handlers = new Map<string, EventHandler>();
  private seq = 0;

  constructor(private readonly ctx: Pick<ConnectorContext, 'emit'>) {}

  /** Register a local subscriber. */
  subscribe(handler: EventHandler): EventSubscription {
    const id = `ent-sub-${++this.seq}`;
    this.handlers.set(id, handler);
    return {
      id,
      unsubscribe: () => {
        this.handlers.delete(id);
      },
    };
  }

  /** Fan an event out to local subscribers and the registry sink. */
  emit(event: ConnectorEvent): void {
    this.ctx.emit(event);
    for (const handler of [...this.handlers.values()]) {
      const done = handler(event);
      if (done instanceof Promise) void done.catch(() => undefined);
    }
  }

  /** Count of live local subscribers (diagnostics + tests). */
  subscriberCount(): number {
    return this.handlers.size;
  }
}

/* ------------------------------------------------------------------ */
/* Safety port extraction                                              */
/* ------------------------------------------------------------------ */

/** Safety ports handed to an enterprise connector via its config record. */
export interface EnterpriseSafetyPorts {
  policyGate?: SafetyPolicyGate;
  auditSink?: AuditSinkPort;
  piiScan?: PiiScanPort;
  bus?: EventBus;
  actorId?: string;
}

/**
 * Duck-typed extraction of the safety ports from a raw config record (the
 * registry config is `Record<string, unknown>`; shapes are runtime-checked —
 * never `any`-cast). Identical contract to the personal suite's extractor
 * but kept suite-local: enterprise + personal never import each other.
 */
export function extractEnterpriseSafetyPorts(raw: unknown): EnterpriseSafetyPorts {
  if (raw === null || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: EnterpriseSafetyPorts = {};
  const gate = rec['policyGate'];
  if (isShape(gate, ['evaluate'])) out.policyGate = gate as SafetyPolicyGate;
  const sink = rec['auditSink'];
  if (isShape(sink, ['append'])) out.auditSink = sink as AuditSinkPort;
  const pii = rec['piiScan'];
  if (isShape(pii, ['detect', 'redact'])) out.piiScan = pii as PiiScanPort;
  const bus = rec['bus'];
  if (isShape(bus, ['publish', 'subscribe'])) out.bus = bus as EventBus;
  if (typeof rec['actorId'] === 'string' && rec['actorId'].length > 0) out.actorId = rec['actorId'];
  return out;
}

function isShape(value: unknown, methods: readonly string[]): boolean {
  return value !== null && value !== undefined && typeof value === 'object' && methods.every((m) => typeof (value as Record<string, unknown>)[m] === 'function');
}

/* ------------------------------------------------------------------ */
/* Enterprise bridge factory                                           */
/* ------------------------------------------------------------------ */

/** Options for the enterprise bridge factory. */
export interface EnterpriseBridgeOptions {
  platform: string;
  /** Raw connector config (ports live under the 'safety' key). */
  config: Record<string, unknown>;
  /** Tenant whose policy profile gates the actions. */
  tenant: TenantContext;
  /** Endpoint registry for residency enforcement. */
  endpoints: EndpointRegistry;
  now?: () => number;
}

/**
 * TenantStampingAuditSink — wraps the real audit sink and stamps EVERY
 * audit event's params with the tenant context (tenantId, workspaceId,
 * residency, policy profile) before append. This is how the tenant rides
 * into the hash-chained audit trail for every enterprise connector action
 * (receive, send, lifecycle, rate-limit hit) — not just policy decisions.
 */
class TenantStampingAuditSink implements AuditSinkPort {
  constructor(
    private readonly inner: AuditSinkPort,
    private readonly tenant: TenantContext,
  ) {}

  async append(event: AuditEventInput): Promise<{ id: string }> {
    return this.inner.append({
      ...event,
      action: {
        ...event.action,
        params: { ...tenantAuditStamp(this.tenant), ...event.action.params },
      },
    });
  }
}

/**
 * Build the enterprise ConnectorSafetyBridge: mode 'enterprise', actor labeled
 * with the tenant, core policy gate wrapped by TenantPolicyGate.
 */
export function buildEnterpriseSafetyBridge(opts: EnterpriseBridgeOptions): ConnectorSafetyBridge {
  const ports = extractEnterpriseSafetyPorts(opts.config['safety']);
  const gate = ports.policyGate
    ? new TenantPolicyGate(ports.policyGate, opts.tenant, opts.endpoints, opts.now)
    : undefined;
  const actor: ActorRef = ports.actorId !== undefined
    ? { type: 'system', id: ports.actorId }
    : { type: 'system', id: `enterprise-connector:${opts.platform}:${opts.tenant.tenantId}` };
  return new ConnectorSafetyBridge({
    platform: opts.platform,
    mode: 'enterprise',
    actor,
    piiScan: ports.piiScan,
    policyGate: gate,
    auditSink: ports.auditSink !== undefined ? new TenantStampingAuditSink(ports.auditSink, opts.tenant) : undefined,
    bus: ports.bus,
    now: opts.now,
  });
}

/**
 * Enterprise outbound authorization: policy gate + tenant stamping into the
 * audited params. Every connector action funnels through this helper so the
 * tenant always appears in the audit trail.
 */
export async function authorizeTenantAction(
  bridge: ConnectorSafetyBridge,
  tenant: TenantContext,
  action: { name: string; params: Record<string, unknown>; hosts?: string[] },
  opts: { traceId?: string } = {},
): Promise<void> {
  await bridge.authorizeOutbound(
    {
      kind: 'tool-call',
      name: action.name,
      params: { ...tenantAuditStamp(tenant), ...action.params },
    },
    { ...opts, hosts: action.hosts },
  );
}

/**
 * Inbound PII/DLP scan hook for non-message payloads (DLP content scanning on
 * Slack enterprise events, WhatsApp media metadata, ...). Returns findings so
 * callers can drop/quarantine flagged content. The scan port is optional —
 * absent scanner = no findings (documented, not fail-closed: inbound reads
 * must not be blocked by a missing optional scanner).
 */
export function scanInboundContent(
  piiScan: PiiScanPort | undefined,
  text: string,
): { findings: number; redacted: string; flagged: boolean } {
  if (!piiScan) return { findings: 0, redacted: text, flagged: false };
  const findings = piiScan.detect(text);
  if (findings.length === 0) return { findings: 0, redacted: text, flagged: false };
  const redacted = piiScan.redact(text);
  return { findings: findings.length, redacted: redacted.text, flagged: true };
}
