/**
 * Slack enterprise Events API receiver: HTTP-push events on the core webhook
 * transport model — v0 HMAC-SHA256 signature verification over
 * `v0:<timestamp>:<body>` with replay-window checks, the URL-verification
 * challenge handshake, retry dedupe (Slack redelivers up to 3×), and a DLP
 * content-scanning hook that runs on EVERY inbound event before dispatch.
 */
import { ConnectorValidationError } from '../../core/errors/index.js';
import { hmacSha256, safeEqual } from '../../../core/utils/index.js';
import type { ConnectorSafetyBridge } from '../../core/safety-bridge/bridge.js';
import type { PiiScanPort } from '../../core/safety-bridge/bridge.js';
import type { ConnectorEvent } from '../../core/schemas/events.js';
import { scanInboundContent } from '../safety.js';
import {
  SlackEnterpriseEventCallbackSchema,
  SlackUrlVerificationSchema,
  parseSlackEnterprisePayload,
  type SlackEnterpriseEventCallback,
} from './schemas.js';

/** A raw Events API delivery (headers + body). */
export interface SlackEventDelivery {
  body: string;
  /** X-Slack-Signature (v0=hex). */
  signature: string;
  /** X-Slack-Request-Timestamp (unix seconds, string). */
  timestamp: string;
}

/** Result of handling one delivery. */
export interface SlackEventResult {
  /** 'challenge' = handshake answered; 'event' = dispatched; 'dropped' = dedupe/quarantine. */
  kind: 'challenge' | 'event' | 'dropped';
  /** The challenge echo (kind='challenge' only). */
  challenge?: string;
  /** Rejection reason (kind='dropped' only). */
  reason?: string;
  /** True when the DLP scanner quarantined the event. */
  quarantined?: boolean;
}

/** Options for the receiver. */
export interface SlackEventsReceiverOptions {
  signingSecret: string;
  verificationToken: string | null;
  dlpQuarantine: boolean;
  retryDedupeMs: number;
  bridge: ConnectorSafetyBridge;
  piiScan?: PiiScanPort;
  now?: () => number;
}

/**
 * Slack signature base string: `v0:<timestamp>:<body>` (Slack signing spec).
 */
export function slackSignatureBase(timestamp: string, body: string): string {
  return `v0:${timestamp}:${body}`;
}

/** Compute the expected `v0=<hex>` signature for a delivery. */
export function slackSignature(secret: string, timestamp: string, body: string): string {
  return `v0=${hmacSha256(secret, slackSignatureBase(timestamp, body))}`;
}

/** Timing-safe verification with replay window (Slack guidance: 5 min). */
export function verifySlackSignature(secret: string, delivery: SlackEventDelivery, maxAgeMs = 5 * 60_000, now = Date.now()): { ok: boolean; reason?: string } {
  const ts = Number(delivery.timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'bad timestamp' };
  const age = now - ts * 1000;
  if (age > maxAgeMs) return { ok: false, reason: `timestamp too old (${age}ms)` };
  if (age < -maxAgeMs) return { ok: false, reason: `timestamp in future (${age}ms)` };
  const expected = slackSignature(secret, delivery.timestamp, delivery.body);
  if (delivery.signature.length === 0) return { ok: false, reason: 'missing signature' };
  if (!safeEqual(expected, delivery.signature)) return { ok: false, reason: 'signature mismatch' };
  return { ok: true };
}

/**
 * SlackEventsReceiver — the enterprise inbound choke point. Every delivery:
 * 1. signature verification (fail-closed),
 * 2. url_verification challenge echo,
 * 3. retry dedupe by event_id (Slack retries on non-2xx/timeouts),
 * 4. DLP content scan on the event text — quarantined events are audited and
 *    dropped (config) or forwarded redacted,
 * 5. dispatch through the safety-bridge inbound pipeline.
 */
export class SlackEventsReceiver {
  private readonly opts: SlackEventsReceiverOptions;
  private readonly seen = new Map<string, number>();

  constructor(opts: SlackEventsReceiverOptions) {
    this.opts = opts;
  }

  /** Stats for health reporting. */
  stats(): { dispatched: number; deduped: number; quarantined: number; rejected: number } {
    return {
      dispatched: this.dispatched,
      deduped: this.deduped,
      quarantined: this.quarantined,
      rejected: this.rejected,
    };
  }

  private dispatched = 0;
  private deduped = 0;
  private quarantined = 0;
  private rejected = 0;

  /** Handle one delivery; the returned result drives the HTTP response. */
  async receive(delivery: SlackEventDelivery, onEvent: (callback: SlackEnterpriseEventCallback, text: string) => Promise<void>): Promise<SlackEventResult> {
    const nowFn = this.opts.now ?? Date.now;
    const verify = verifySlackSignature(this.opts.signingSecret, delivery, 5 * 60_000, nowFn());
    if (!verify.ok) {
      this.rejected++;
      // fail-closed: bad signature = reject the delivery, no event processing
      return { kind: 'dropped', reason: `signature: ${verify.reason ?? 'rejected'}` };
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(delivery.body) as unknown;
    } catch {
      this.rejected++;
      return { kind: 'dropped', reason: 'unparseable body' };
    }
    // 1. handshake: Slack verifies the events URL once with a challenge echo
    const challenge = SlackUrlVerificationSchema.safeParse(parsedJson);
    if (challenge.success) {
      return { kind: 'challenge', challenge: challenge.data.challenge };
    }
    // 2. callback events (legacy token check when configured)
    const callback = parseSlackEnterprisePayload(SlackEnterpriseEventCallbackSchema, parsedJson, 'event callback');
    if (this.opts.verificationToken !== null && callback.token !== undefined && callback.token !== this.opts.verificationToken) {
      this.rejected++;
      return { kind: 'dropped', reason: 'verification token mismatch' };
    }
    // 3. retry dedupe (Slack retries up to 3× with X-Slack-Retry-Num)
    const now = nowFn();
    const lastSeen = this.seen.get(callback.event_id);
    if (lastSeen !== undefined && now - lastSeen < this.opts.retryDedupeMs) {
      this.deduped++;
      return { kind: 'dropped', reason: `retry of event ${callback.event_id}` };
    }
    this.seen.set(callback.event_id, now);
    // 4. DLP content scan on the event text — every inbound event, before dispatch
    const text = extractEventText(callback);
    const scan = scanInboundContent(this.opts.piiScan, text);
    if (scan.flagged) {
      if (this.opts.dlpQuarantine) {
        this.quarantined++;
        await this.opts.bridge.processInbound(
          {
            id: callback.event_id,
            platform: 'slack',
            channelId: 'quarantine',
            channelType: 'channel',
            threadId: null,
            parentId: null,
            author: { platformUserId: 'dlp-scanner', username: 'dlp', displayName: null, isBot: true, isSelf: false },
            text: `[DLP QUARANTINED] ${scan.redacted}`,
            blocks: [],
            attachments: [],
            mentions: [],
            reactions: [],
            createdAt: now,
            editedAt: null,
            deletedAt: null,
            delivery: { status: 'sent', at: null, error: null },
            language: null,
            pinned: false,
            silent: true,
            raw: null,
          },
          { traceId: `slack-dlp-${callback.event_id}` },
        );
        return { kind: 'dropped', reason: 'dlp quarantine', quarantined: true };
      }
      // forward the redacted variant
      await onEvent(callback, scan.redacted);
      this.dispatched++;
      return { kind: 'event', quarantined: false };
    }
    // 5. dispatch
    await onEvent(callback, text);
    this.dispatched++;
    return { kind: 'event' };
  }

  /** Prune expired dedupe entries (call periodically). */
  pruneDedupe(now: number): void {
    for (const [id, at] of this.seen) {
      if (now - at >= this.opts.retryDedupeMs) this.seen.delete(id);
    }
  }
}

/** Extract the displayable text of any event type for DLP scanning. */
function extractEventText(callback: SlackEnterpriseEventCallback): string {
  if (callback.event.type === 'message') return callback.event.text;
  return callback.event.text;
}

/** Map an Events API callback into a ConnectorEvent (message.received). */
export function slackEnterpriseMessageEvent(
  callback: SlackEnterpriseEventCallback,
  text: string,
  now: number,
): ConnectorEvent {
  if (callback.event.type !== 'message' && callback.event.type !== 'app_mention') {
    throw new ConnectorValidationError(`cannot map slack event type '${(callback.event as { type: string }).type}' to a message`, 'slack', []);
  }
  const event = callback.event;
  const channelType: 'dm' | 'group-dm' | 'channel' =
    event.type === 'message'
      ? event.channel_type === 'im'
        ? 'dm'
        : event.channel_type === 'mpim'
          ? 'group-dm'
          : 'channel'
      : 'channel';
  return {
    type: 'message.received',
    message: {
      id: event.ts,
      platform: 'slack',
      channelId: event.channel,
      channelType,
      threadId: event.thread_ts,
      parentId: null,
      author: {
        platformUserId: event.user ?? 'unknown',
        username: event.user ?? 'unknown',
        displayName: null,
        isBot: false,
        isSelf: false,
      },
      text,
      blocks: [],
      attachments: [],
      mentions: [],
      reactions: [],
      createdAt: now,
      editedAt: null,
      deletedAt: null,
      delivery: { status: 'sent', at: null, error: null },
      language: null,
      pinned: false,
      silent: false,
      raw: null,
    },
    receivedAt: now,
  };
}
