// Generic webhook adapter — HMAC-signed machine-to-machine delivery.
/**
 * GenericWebhookAdapter (channel kind `"webhook"`).
 *
 * Transport: POST `{event: "message", at, text, meta}` to the receiver URL
 * resolved from resolver key `webhook.url`, signed with the shared secret
 * from resolver key `webhook.secret` (config fields `credentials.url` /
 * `credentials.secret` may override the references). The body is serialized
 * with `stableStringify` so the byte string covered by the HMAC — and hence
 * the signature — is reproducible on both sides.
 *
 * Signature header: `X-CoWork-Signature: sha256=<hex>` where `<hex>` is
 * `HMAC-SHA256(secret, rawBody)` via `HostCrypto.hmacSha256Hex`.
 *
 * RECEIVER CONTRACT (documented, not enforceable by the engine — we cannot
 * make a remote party verify anything; this is the contract receivers must
 * implement to be safe):
 * 1. Read the RAW request body bytes exactly as transmitted — do not
 *    re-serialize a parsed JSON tree before verifying, or the digest changes.
 * 2. Recompute `HMAC-SHA256(secret, rawBody)` and hex-encode it.
 * 3. Compare it against the value after `sha256=` in `X-CoWork-Signature`
 *    in CONSTANT TIME (e.g. `crypto.timingSafeEqual` on the engine side,
 *    `crypto.timingSafeEqual` in Node, `hmac.compare_digest` in Python).
 *    Never `===`/`==` — string comparison is a timing oracle.
 * 4. Reject deliveries whose `at` timestamp is outside a ±300 s window
 *    (replay protection) and reject plain-HTTP receivers in production.
 * 5. Treat `text`/`meta` as untrusted content — render, never execute.
 *
 * Error mapping: 2xx → ok; 401/403 → `channels.webhook.unauthorized`
 * (signature mismatch — check `webhook.secret` on both sides); other 4xx →
 * `channels.webhook.rejected`; 5xx → ONE ~500 ms retry, then
 * `channels.webhook.server_error`. Local rate discipline: 5 / 5 s, burst 1
 * (conservative default protecting custom receivers).
 */

import { backoffDelay, sleep } from "../shared/async";
import { stripAnsi } from "../shared/text";
import type {
  AdapterDeps,
  ChannelAdapter,
  ChannelFailureCode,
  ChannelKind,
  DeliveryReport,
  OutboundMessage,
} from "./types";
import {
  describeCredential,
  isHttpsUrl,
  MAX_MESSAGE_CHARS,
  resolveCredential,
  type CredentialRef,
} from "./types";
import {
  clampChannelText,
  deliveryFailure,
  deliveryOk,
  jsonBody,
  postJson,
  sanitizeForReport,
  TokenBucket,
  type HttpOutcome,
} from "./kernel";

/** Where the receiver URL lives (config field → canonical resolver key). */
export const WEBHOOK_URL: CredentialRef = { field: "url", canonicalKey: "webhook.url" };

/** Where the signing secret lives (config field → canonical resolver key). */
export const WEBHOOK_SECRET: CredentialRef = { field: "secret", canonicalKey: "webhook.secret" };

/** Header carrying the HMAC signature (see the receiver contract above). */
export const WEBHOOK_SIGNATURE_HEADER = "X-CoWork-Signature";

/** Local discipline: 5 sends / 5 s window, one extra burst slot. */
const WEBHOOK_RATE_LIMIT = 5;
const WEBHOOK_RATE_WINDOW_MS = 5_000;
const WEBHOOK_RATE_BURST = 1;
/** Max time a send may WAIT for a local rate slot before failing fast. */
const WEBHOOK_BUCKET_MAX_WAIT_MS = 10_000;
/** Backoff before the single 5xx retry (jittered via backoffDelay). */
const WEBHOOK_5XX_RETRY_BASE_MS = 500;

const WEBHOOK_TEST_TEXT = "Work channel connectivity test.";

/** The envelope POSTed to the receiver (deterministic key order). */
export interface WebhookEnvelope {
  event: "message";
  at: string;
  text: string;
  meta: Record<string, string>;
}

/**
 * Adapter for an arbitrary signed webhook receiver.
 *
 * Unsigned delivery is refused BY DESIGN: when `webhook.secret` or the
 * crypto port is missing, the adapter reports `channels.not_configured`
 * rather than sending an unsigned body a receiver might mistake for valid.
 *
 * @example
 * ```ts
 * const adapter = new GenericWebhookAdapter({ config, net, clock, secrets, crypto });
 * const report = await adapter.send({ channelId: config.id, text: "build ok" });
 * ```
 */
export class GenericWebhookAdapter implements ChannelAdapter {
  public readonly id: string;
  public readonly kind: ChannelKind = "webhook";
  private readonly deps: AdapterDeps;
  private readonly bucket: TokenBucket;

  constructor(deps: AdapterDeps) {
    this.deps = deps;
    this.id = deps.config.id;
    this.bucket = new TokenBucket({
      name: `webhook:${deps.config.id}`,
      limit: WEBHOOK_RATE_LIMIT,
      windowMs: WEBHOOK_RATE_WINDOW_MS,
      burst: WEBHOOK_RATE_BURST,
      maxWaitMs: WEBHOOK_BUCKET_MAX_WAIT_MS,
      clock: deps.clock,
    });
  }

  /** True when URL + secret resolve and the crypto port is available. */
  public ready(): boolean {
    const url = this.resolveUrl();
    return (
      url !== null &&
      isHttpsUrl(url) &&
      resolveCredential(this.deps.config, this.deps.secrets, WEBHOOK_SECRET) !== null &&
      this.deps.crypto !== undefined
    );
  }

  /**
   * Deliver one signed message; retries a 5xx exactly once.
   *
   * @returns a DeliveryReport for every outcome (never throws except abort)
   * @throws {AbortError} when `signal` fires mid-send
   */
  public async send(msg: OutboundMessage, signal?: AbortSignal): Promise<DeliveryReport> {
    const startedAt = this.deps.clock.monotonicMs();
    const durationMs = (): number =>
      Math.max(0, this.deps.clock.monotonicMs() - startedAt);

    if (msg.channelId !== this.id) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.channel_mismatch",
        `message addressed to "${msg.channelId}" was routed to adapter "${this.id}"`,
      );
    }
    const url = this.resolveUrl();
    if (url === null) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.not_configured",
        `credential ${describeCredential(this.deps.config, WEBHOOK_URL)} did not resolve to an https receiver URL`,
      );
    }
    const secret = resolveCredential(this.deps.config, this.deps.secrets, WEBHOOK_SECRET);
    if (secret === null) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.not_configured",
        `credential ${describeCredential(this.deps.config, WEBHOOK_SECRET)} is not resolvable — unsigned delivery is refused by design`,
      );
    }
    const crypto = this.deps.crypto;
    if (crypto === undefined) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.not_configured",
        "HostCrypto port not injected — HMAC signing is unavailable",
      );
    }

    const envelope: WebhookEnvelope = {
      event: "message",
      at: this.deps.clock.nowIso(),
      text: clampChannelText(stripAnsi(msg.text), MAX_MESSAGE_CHARS).text,
      meta: msg.meta ?? {},
    };
    // WHY stableStringify: the HMAC covers this exact byte string; sorted
    // keys make the signature reproducible for the receiver's re-serialization.
    const body = jsonBody(envelope);
    const signature = `sha256=${crypto.hmacSha256Hex(secret, body)}`;
    const headers: Record<string, string> = { [WEBHOOK_SIGNATURE_HEADER]: signature };
    const secrets = [url, secret];

    const slotAcquired = await this.bucket.acquire(signal);
    if (!slotAcquired) {
      const snap = this.bucket.snapshot();
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.rate_limited",
        `local rate window exhausted (${snap.used}/${snap.capacity} in ${snap.windowMs}ms window); would wait longer than ${WEBHOOK_BUCKET_MAX_WAIT_MS}ms — failing fast`,
      );
    }

    let outcome = await postJson(this.deps.net, { url, body, headers, signal });
    if (outcome.ok && outcome.response.status >= 500 && outcome.response.status < 600) {
      await sleep(backoffDelay(1, WEBHOOK_5XX_RETRY_BASE_MS, WEBHOOK_5XX_RETRY_BASE_MS), signal);
      outcome = await postJson(this.deps.net, { url, body, headers, signal });
    }
    return this.reportFromOutcome(outcome, secrets, durationMs());
  }

  /**
   * Round-trip probe through the real send path — the receiver sees a
   * signed, clearly-labeled test envelope.
   */
  public test(signal?: AbortSignal): Promise<DeliveryReport> {
    return this.send({ channelId: this.id, text: WEBHOOK_TEST_TEXT }, signal);
  }

  /** Resolve (and validate) the receiver URL; null when unusable. */
  private resolveUrl(): string | null {
    const url = resolveCredential(this.deps.config, this.deps.secrets, WEBHOOK_URL);
    if (url === null) return null;
    return isHttpsUrl(url) ? url : null;
  }

  /** Map a transport outcome to a report; `secrets` scrub the message. */
  private reportFromOutcome(
    outcome: HttpOutcome,
    secrets: readonly string[],
    durationMs: number,
  ): DeliveryReport {
    if (!outcome.ok) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs,
        outcome.code,
        sanitizeForReport(outcome.message, secrets),
      );
    }
    const { status, bodyText } = outcome.response;
    if (status >= 200 && status < 300) {
      return deliveryOk(this.id, this.deps.clock, durationMs, `accepted by receiver (HTTP ${status})`);
    }
    const body = bodyText.trim();
    const detail = body.length > 0 ? body : `HTTP ${status} from receiver`;
    return deliveryFailure(
      this.id,
      this.deps.clock,
      durationMs,
      webhookFailureCode(status),
      sanitizeForReport(detail, secrets),
    );
  }
}

/** Map a receiver HTTP status to a stable failure code. */
export function webhookFailureCode(status: number): ChannelFailureCode {
  if (status === 401 || status === 403) return "channels.webhook.unauthorized";
  if (status >= 400 && status < 500) return "channels.webhook.rejected";
  return "channels.webhook.server_error";
}
