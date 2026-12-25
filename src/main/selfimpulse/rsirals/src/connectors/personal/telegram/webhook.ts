/**
 * Telegram webhook receiver (personal connector): the webhook-mode
 * alternative to getUpdates long polling. Telegram authenticates deliveries
 * with a static secret header (X-Telegram-Bot-Api-Secret-Token) set via
 * setWebhook — NOT an HMAC signature — so this receiver verifies the header
 * in constant time (core utils safeEqual), fails closed on mismatch, keeps
 * the same receive()/stats() surface as the core WebhookTransport, and
 * forwards accepted bodies into the same update pipeline as polling.
 * (Deviation from the HMAC-based core WebhookTransport is documented in the
 * module doc + task report: Telegram's scheme is bearer-secret, not HMAC.)
 */
import { safeEqual } from '../../../core/utils/crypto.js';
import type { TransportFrame } from '../../core/connection/transports.js';

/** Options for the receiver. */
export interface TelegramWebhookReceiverOptions {
  /** The secret token configured in setWebhook. */
  secretToken: string;
  clock: { now(): number };
  /** Dispatch the accepted JSON body. */
  onFrame: (frame: TransportFrame) => void;
  /** Rejected deliveries (audit hook). */
  onRejected?: (delivery: { body: string; reason: string; at: number }) => void;
}

/** Case-insensitive header lookup. */
function headerValue(headers: Readonly<Record<string, string>>, name: string): string | null {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

/**
 * TelegramWebhookReceiver — push-driven transport for Telegram updates.
 * `receive(body, headers)` returns true when accepted + dispatched; invalid or
 * missing secret tokens reject fail-closed (Telegram retries — idempotency
 * is guaranteed upstream by update_id dedup in the update pipeline).
 */
export class TelegramWebhookReceiver {
  private received = 0;
  private rejected = 0;
  private lastRejection: string | null = null;

  constructor(private readonly opts: TelegramWebhookReceiverOptions) {}

  /** Process one delivery (returns true when accepted + dispatched). */
  receive(body: string, headers: Readonly<Record<string, string>>): boolean {
    const at = this.opts.clock.now();
    const presented = headerValue(headers, 'x-telegram-bot-api-secret-token') ?? '';
    if (presented.length === 0) {
      return this.reject(body, at, 'missing X-Telegram-Bot-Api-Secret-Token');
    }
    if (!safeEqual(presented, this.opts.secretToken)) {
      return this.reject(body, at, 'secret token mismatch');
    }
    // fail-closed on non-JSON bodies (Telegram always sends JSON)
    if (!this.isJson(body)) {
      return this.reject(body, at, 'non-JSON body');
    }
    this.received++;
    this.opts.onFrame({ data: body, at });
    return true;
  }

  /** Stats for health reporting. */
  stats(): { received: number; rejected: number; lastRejection: string | null } {
    return { received: this.received, rejected: this.rejected, lastRejection: this.lastRejection };
  }

  private reject(body: string, at: number, reason: string): boolean {
    this.rejected++;
    this.lastRejection = reason;
    this.opts.onRejected?.({ body, reason, at });
    return false;
  }

  private isJson(body: string): boolean {
    try {
      JSON.parse(body);
      return true;
    } catch {
      return false;
    }
  }
}
