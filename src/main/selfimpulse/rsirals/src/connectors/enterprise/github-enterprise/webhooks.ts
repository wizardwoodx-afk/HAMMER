/**
 * GitHub App webhook validation + event routing (enterprise connector):
 * every delivery carries X-Hub-Signature-256 = `sha256=<hex>` HMAC over the
 * raw body with the app's webhook secret — verified timing-safely,
 * fail-closed, then routed by event name (installation lifecycle, issues)
 * with delivery-id dedupe.
 */
import { hmacSha256, safeEqual } from '../../../core/utils/index.js';
import {
  GitHubInstallationEventSchema,
  GitHubIssuesEventSchema,
  parseGitHubPayload,
  type GitHubInstallationEvent,
  type GitHubIssuesEvent,
} from './schemas.js';

/** Expected signature header for a raw body (sha256=<hex hmac>). */
export function githubWebhookSignature(webhookSecret: string, rawBody: string): string {
  return `sha256=${hmacSha256(webhookSecret, rawBody)}`;
}

/** Timing-safe delivery verification. */
export function verifyGitHubWebhook(webhookSecret: string, rawBody: string, signature: string): { ok: boolean; reason?: string } {
  if (signature.length === 0) return { ok: false, reason: 'missing signature' };
  const expected = githubWebhookSignature(webhookSecret, rawBody);
  if (!safeEqual(expected, signature)) return { ok: false, reason: 'signature mismatch' };
  return { ok: true };
}

/** Parsed, typed inbound webhook event. */
export type GitHubInboundEvent =
  | { kind: 'installation'; action: GitHubInstallationEvent['action']; event: GitHubInstallationEvent }
  | { kind: 'issues'; action: GitHubIssuesEvent['action']; event: GitHubIssuesEvent };

/** Result of handling one delivery. */
export interface GitHubWebhookResult {
  ok: boolean;
  reason?: string;
  event?: GitHubInboundEvent;
}

/**
 * GitHubWebhookReceiver — the inbound choke point: signature verification,
 * delivery-id dedupe, per-event parse, then typed dispatch. Installation
 * `deleted`/`suspend` events also surface as credential-eviction hooks
 * (the connector drops the cached installation token).
 */
export class GitHubWebhookReceiver {
  private readonly seenDeliveries = new Map<string, number>();
  private readonly secret: string;
  private readonly now: () => number;

  constructor(opts: { webhookSecret: string; now?: () => number }) {
    this.secret = opts.webhookSecret;
    this.now = opts.now ?? Date.now;
  }

  /** Handle one delivery (headers + raw body). */
  receive(delivery: { event: string; signature: string; rawBody: string; deliveryId: string }): GitHubWebhookResult {
    const verify = verifyGitHubWebhook(this.secret, delivery.rawBody, delivery.signature);
    if (!verify.ok) return { ok: false, reason: `signature: ${verify.reason ?? 'rejected'}` };
    const now = this.now();
    const lastSeen = this.seenDeliveries.get(delivery.deliveryId);
    if (lastSeen !== undefined) {
      return { ok: false, reason: `duplicate delivery ${delivery.deliveryId}` };
    }
    this.seenDeliveries.set(delivery.deliveryId, now);
    this.prune(now);
    let json: unknown;
    try {
      json = JSON.parse(delivery.rawBody) as unknown;
    } catch {
      return { ok: false, reason: 'unparseable body' };
    }
    switch (delivery.event) {
      case 'installation':
      case 'installation_repositories': {
        const event = parseGitHubPayload(GitHubInstallationEventSchema, json, 'installation event');
        return { ok: true, event: { kind: 'installation', action: event.action, event } };
      }
      case 'issues': {
        const event = parseGitHubPayload(GitHubIssuesEventSchema, json, 'issues event');
        return { ok: true, event: { kind: 'issues', action: event.action, event } };
      }
      default:
        return { ok: false, reason: `unhandled event '${delivery.event}'` };
    }
  }

  /** Prune old delivery ids (bounded memory). */
  prune(now: number, keepMs = 30 * 60_000): void {
    for (const [id, at] of this.seenDeliveries) {
      if (now - at >= keepMs) this.seenDeliveries.delete(id);
    }
  }

  /** Seen-delivery count (diagnostics). */
  get seen(): number {
    return this.seenDeliveries.size;
  }
}

/** Validate a raw issues-event body without a delivery (tests + replay). */
export function parseIssuesEvent(body: unknown): GitHubIssuesEvent {
  return parseGitHubPayload(GitHubIssuesEventSchema, body, 'issues event');
}
