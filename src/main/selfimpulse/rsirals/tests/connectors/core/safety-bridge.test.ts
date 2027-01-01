/** Safety bridge (REQUIRED coverage): inbound PII scan hook, outbound policy
 * gate against the REAL src/safety PolicyEngine (fail-closed), audit events
 * emitted into the REAL hash-chained audit log for every connector action,
 * and ConnectorEvent fan-out onto the core EventBus. Tokens never leak. */
import { describe, expect, it } from 'vitest';
import { ConnectorSafetyBridge, type PiiScanPort, type SafetyPolicyGate } from '../../../src/connectors/core/safety-bridge/bridge.js';
import { ConnectorPolicyDeniedError, ConnectorError } from '../../../src/connectors/core/errors/index.js';
import { CONNECTOR_TOPICS } from '../../../src/connectors/core/schemas/events.js';
import type { NormalizedMessage, SendMessageInput } from '../../../src/connectors/core/schemas/message.js';
import { NormalizedMessageSchema } from '../../../src/connectors/core/schemas/message.js';
import { PolicyEngine, type PolicyDecision, type PolicyEvaluationInput } from '../../../src/safety/policy/engine.js';
import type { PolicyDocument } from '../../../src/safety/policy/dsl.js';
import { PiiRedactor } from '../../../src/safety/pii/redactor.js';
import { HashChainedAuditLog, MemoryAppendSink } from '../../../src/safety/audit/audit-log.js';
import { EventBus } from '../../../src/core/eventbus/bus.js';

const T0 = 1_700_000_000_000;

/** Connector policy: allow sends, deny deletes, deny everything else. */
const connectorPolicy: PolicyDocument = {
  policyId: 'connector-bridge-test',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'allow-slack-send', description: 'user-approved slack sends', effect: 'allow', scope: { kinds: ['tool-call'], names: ['connector.slack.sendMessage'] }, priority: 10 },
    { id: 'deny-slack-delete', description: 'message deletion is irreversible', effect: 'deny', scope: { kinds: ['tool-call'], names: ['connector.slack.deleteMessage'] }, priority: 20 },
  ],
};

interface Harness {
  bridge: ConnectorSafetyBridge;
  audit: HashChainedAuditLog;
  sink: MemoryAppendSink;
  bus: EventBus;
  busEvents: Array<{ topic: string; payload: unknown }>;
  now: () => number;
}

function harness(opts: { policyGate?: SafetyPolicyGate | null; pii?: PiiScanPort | null } = {}): Harness {
  const t = T0;
  const now = () => t;
  const sink = new MemoryAppendSink();
  const audit = new HashChainedAuditLog({ secret: 'bridge-test-secret', anchorEvery: 100 }, sink);
  const bus = new EventBus({ now });
  const busEvents: Array<{ topic: string; payload: unknown }> = [];
  for (const topic of Object.values(CONNECTOR_TOPICS)) {
    bus.subscribe(topic, (env) => {
      busEvents.push({ topic: env.topic, payload: env.payload });
    });
  }
  const bridge = new ConnectorSafetyBridge({
    platform: 'slack',
    mode: 'personal',
    now,
    piiScan: opts.pii === null ? undefined : opts.pii ?? new PiiRedactor({ hashKey: 'pii-key' }),
    policyGate: opts.policyGate === null ? undefined : opts.policyGate ?? new PolicyEngine(connectorPolicy),
    auditSink: audit,
    bus,
    traceId: 'trace-bridge-1',
  });
  return { bridge, audit, sink, bus, busEvents, now: () => t };
}

function message(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return NormalizedMessageSchema.parse({
    id: 'm-1',
    platform: 'slack',
    channelId: 'C1',
    author: { platformUserId: 'U1', username: 'alice', displayName: 'Alice', isBot: false, isSelf: false },
    text: 'hello',
    createdAt: T0,
    ...overrides,
  });
}

function sendInput(overrides: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    channelId: 'C1',
    text: 'hi there',
    threadId: null,
    parentId: null,
    attachments: [],
    mentions: [],
    silent: false,
    clientTag: null,
    ...overrides,
  };
}

describe('inbound: PII scan + redaction + audit + bus', () => {
  it('scans, redacts the stored text, audits the receive and publishes message.received', async () => {
    const { bridge, sink, bus, busEvents } = harness();
    const result = await bridge.processInbound(message({ text: 'reach me at alice@example.com or +1 415 555 2671 thanks' }));
    // PII was detected and the stored text is the redacted variant
    expect(result.piiFindings.length).toBeGreaterThanOrEqual(2);
    expect(result.redacted).toBe(true);
    expect(result.message.text).not.toContain('alice@example.com');
    expect(result.message.text).not.toContain('+1 415 555 2671');
    // the audit trail recorded the receive with finding counts (no raw PII)
    const lines = await sink.readFrom(0);
    expect(lines).toHaveLength(1);
    const auditEvent = JSON.parse(lines[0]!) as { action: { name: string; params: Record<string, unknown> }; outcome: string };
    expect(auditEvent.action.name).toBe('connector.receive');
    expect(auditEvent.action.params).toMatchObject({ messageId: 'm-1', channelId: 'C1', piiFindings: result.piiFindings.length });
    expect(auditEvent.action.params['redacted']).toBe(true);
    expect(lines[0]).not.toContain('alice@example.com');
    // the ConnectorEvent reached the core bus with the redacted payload
    const received = busEvents.find((e) => e.topic === CONNECTOR_TOPICS.messageReceived);
    expect(received).toBeDefined();
    expect((received!.payload as { message: NormalizedMessage }).message.text).toBe(result.message.text);
    expect(bus.published).toBe(1);
  });

  it('keeps the original text when redaction is disabled or no scanner is configured', async () => {
    const { bridge: noScan } = harness({ pii: null });
    const clean = await noScan.processInbound(message({ text: 'no scanner attached' }));
    expect(clean.piiFindings).toEqual([]);
    expect(clean.redacted).toBe(false);
    expect(clean.message.text).toBe('no scanner attached');

    const { bridge } = harness();
    const kept = await bridge.processInbound(message({ text: 'mail me at bob@example.com' }), { redactText: false });
    expect(kept.redacted).toBe(false);
    expect(kept.message.text).toContain('bob@example.com'); // findings still reported
    expect(kept.piiFindings.length).toBeGreaterThanOrEqual(1);
  });
});

describe('outbound: policy gate (REAL PolicyEngine)', () => {
  it('allows policy-approved sends and audits success', async () => {
    const { bridge, sink, busEvents } = harness();
    const decision = await bridge.authorizeOutboundMessage(sendInput());
    expect(decision.allowed).toBe(true);
    expect(decision.decision!.matchedRule).toBe('allow-slack-send');
    expect(decision.auditEventId).toBeTruthy();
    const line = JSON.parse((await sink.readFrom(0))[0]!) as { action: { name: string }; outcome: string };
    expect(line.action.name).toBe('connector.send');
    expect(line.outcome).toBe('success');
    expect(busEvents.find((e) => e.topic === CONNECTOR_TOPICS.messageSent)).toBeUndefined(); // sends are not bus events until the platform confirms
  });

  it('POLICY-DENIED outbound is blocked: explicit rule denial throws ConnectorPolicyDeniedError', async () => {
    const { bridge, sink } = harness();
    const denial = bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.deleteMessage', params: { messageId: 'm-1' } });
    await expect(denial).rejects.toThrow(ConnectorPolicyDeniedError);
    await expect(denial).rejects.toThrow(/policy denied outbound 'connector\.slack\.deleteMessage'/);
    await expect(denial).rejects.toMatchObject({ rule: 'deny-slack-delete' });
    // the denial was audited with outcome 'denied' + warning severity
    const line = JSON.parse((await sink.readFrom(0))[0]!) as { outcome: string; severity: string; action: { params: Record<string, unknown> } };
    expect(line.outcome).toBe('denied');
    expect(line.severity).toBe('warning');
    expect(line.action.params).toMatchObject({ action: 'connector.slack.deleteMessage', effect: 'deny', matchedRule: 'deny-slack-delete' });
  });

  it('default-deny blocks unknown actions and names the default rule', async () => {
    const { bridge } = harness();
    const denial = bridge.authorizeOutbound({ kind: 'command', name: 'connector.slack.purgeWorkspace', params: {} });
    await expect(denial).rejects.toThrow(ConnectorPolicyDeniedError);
    await expect(denial).rejects.toMatchObject({ rule: 'default' }); // nomos: no rule matched ⇒ default
  });

  it('requires-approval decisions are surfaced to the caller (not silently allowed)', async () => {
    const gate: SafetyPolicyGate = {
      evaluate: (): PolicyDecision => ({
        effect: 'requires-approval',
        explanation: [],
        matchedRule: 'needs-human',
        quorum: 2,
        at: T0,
      }),
    };
    const { bridge } = harness({ policyGate: gate });
    const decision = await bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.sendMessage', params: {} });
    expect(decision.allowed).toBe(true); // the connector MAY proceed after HITL — decision carries quorum
    expect(decision.decision!.effect).toBe('requires-approval');
    expect(decision.decision!.quorum).toBe(2);
  });

  it('fail-closed: no policy gate configured blocks every outbound action', async () => {
    const { bridge, sink } = harness({ policyGate: null });
    const blocked = bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.sendMessage', params: {} });
    await expect(blocked).rejects.toThrow(ConnectorPolicyDeniedError);
    await expect(blocked).rejects.toThrow(/no policy gate configured/);
    expect(await sink.count()).toBe(0); // nothing auditable happened
  });

  it('a crashing gate fails closed with an audit failure record', async () => {
    const gate: SafetyPolicyGate = {
      evaluate: (_input: PolicyEvaluationInput): PolicyDecision => {
        throw new Error('engine exploded');
      },
    };
    const { bridge, sink } = harness({ policyGate: gate });
    const blocked = bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.sendMessage', params: {} });
    await expect(blocked).rejects.toThrow(ConnectorPolicyDeniedError);
    await expect(blocked).rejects.toThrow(/policy gate error/);
    await expect(blocked).rejects.toMatchObject({ rule: 'gate-error' });
    const line = JSON.parse((await sink.readFrom(0))[0]!) as { outcome: string; action: { params: Record<string, unknown> } };
    expect(line.outcome).toBe('failure');
    expect(JSON.stringify(line.action.params)).toContain('engine exploded');
  });

  it('rate-limited subjects are denied by the real engine governance counters', async () => {
    const policy: PolicyDocument = {
      policyId: 'rate-capped',
      version: 1,
      defaultEffect: 'allow',
      rules: [
        { id: 'burst-cap', description: 'cap sends', effect: 'allow', scope: { kinds: ['tool-call'] }, rate: { maxCalls: 2, windowMs: 60_000 }, priority: 5 },
      ],
    };
    const { bridge } = harness({ policyGate: new PolicyEngine(policy) });
    const action = { kind: 'tool-call' as const, name: 'connector.slack.sendMessage', params: {} };
    expect((await bridge.authorizeOutbound(action, { subject: 'user-b' })).decision!.effect).toBe('allow');
    expect((await bridge.authorizeOutbound(action, { subject: 'user-b' })).decision!.effect).toBe('allow');
    const third = bridge.authorizeOutbound(action, { subject: 'user-b' });
    await expect(third).rejects.toThrow(ConnectorPolicyDeniedError); // same subject → 3rd call over the cap
  });
});

describe('audit events for lifecycle, auth and rate limits', () => {
  it('records connect/disconnect, auth refreshes and rate-limit hits; chain verifies', async () => {
    const { bridge, audit, sink, busEvents } = harness();
    const connectId = await bridge.recordLifecycle('connect', { channelId: 'C1' });
    const authId = await bridge.recordAuthRefresh('success', 'auth:slack');
    const rlId = await bridge.recordRateLimitHit({ bucket: 'chat:write', global: false, retryAfterMs: 30_000 });
    const disconnectId = await bridge.recordLifecycle('disconnect', {});
    for (const id of [connectId, authId, rlId, disconnectId]) expect(id).toBeTruthy();
    const events = await audit.readFrom(0);
    expect(events.map((e) => e.action.name)).toEqual(['connector.connect', 'connector.auth.refresh', 'connector.ratelimit.hit', 'connector.disconnect']);
    expect(events.map((e) => e.outcome)).toEqual(['success', 'success', 'denied', 'success']);
    // auth + ratelimit events also fanned out onto the bus
    expect(busEvents.find((e) => e.topic === CONNECTOR_TOPICS.authRefreshed)).toMatchObject({ payload: { providerId: 'auth:slack', outcome: 'success' } });
    expect(busEvents.find((e) => e.topic === CONNECTOR_TOPICS.rateLimitHit)).toMatchObject({ payload: { bucket: 'chat:write', retryAfterMs: 30_000 } });
    // the whole hash-chained audit log is tamper-free
    const verification = await audit.verifyChain();
    expect(verification.ok).toBe(true);
    expect(verification.checked).toBe(4);
    expect((await sink.readFrom(0)).length).toBe(4);
  });

  it('auth refresh failures are audited and published token-free', async () => {
    const { bridge, busEvents, sink, audit } = harness();
    const id = await bridge.recordAuthRefresh('failure', 'auth:discord');
    expect(id).toBeTruthy();
    const event = (await audit.readFrom(0))[0]!;
    expect(event.outcome).toBe('failure');
    expect(event.severity).toBe('notice');
    expect(JSON.stringify(event)).not.toContain('token');
    const busEvent = busEvents.find((e) => e.topic === CONNECTOR_TOPICS.authRefreshed);
    expect((busEvent!.payload as { outcome: string }).outcome).toBe('failure');
    expect((await sink.count())).toBe(1);
  });
});

describe('token hygiene', () => {
  it('bearer/slack-token shapes in action details never reach the audit log', async () => {
    const { bridge, sink } = harness();
    await bridge.recordLifecycle('connect', { note: 'use Bearer abc123def456ghi789jkl or xoxb-1234567890abcdefgh to retry' }, 'trace-1');
    const raw = (await sink.readFrom(0)).join('\n');
    expect(raw).not.toContain('abc123def456ghi789jkl');
    expect(raw).toContain('Bearer [REDACTED]');
    expect(raw).toContain('[REDACTED_SLACK_TOKEN]');
  });

  it('the bridge error hierarchy maps onto core codes', () => {
    const denied = new ConnectorPolicyDeniedError('nope', 'slack', 'r1', {});
    expect(denied).toBeInstanceOf(ConnectorError);
    expect(denied.coreCode()).toBe('POLICY_VIOLATION');
    expect(denied.retryable).toBe(false);
  });
});
