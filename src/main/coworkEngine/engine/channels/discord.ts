// Discord adapter — incoming-webhook delivery with hard rate discipline.
/**
 * DiscordAdapter (channel kind `"discord"`).
 *
 * Transport: Discord **incoming webhook** — a single POST per message to the
 * webhook URL resolved from resolver key `discord.webhook_url` (config field
 * `credentials.webhook_url` may override the reference). The URL embeds a
 * webhook token, so it is treated as a secret: masked in logs, scrubbed from
 * every report.
 *
 * Payload: `{ content, allowed_mentions: { parse: [] } }`. Empty
 * `allowed_mentions.parse` is deliberate injection hardening: untrusted tool
 * output that happens to contain `@everyone` or a role ping cannot mention
 * anyone through us.
 *
 * Rate discipline: per-channel in-memory token bucket — 5 sends per 5 s
 * sliding window, burst 1 (timestamps array, see `TokenBucket`). When
 * Discord answers 429, the server's `retry_after` is respected exactly once
 * (capped at 10 s so a channel cannot stall a run); a second 429 fails.
 *
 * Error mapping (HTTP status → stable code):
 * - 429 → `channels.rate_limited` (after the single honored retry)
 * - 401/403/404 → `channels.discord.invalid_webhook` (revoked/moved webhook)
 * - other 4xx → `channels.discord.client_error` (typed, never retried)
 * - 5xx → `channels.discord.server_error` (not retried — Discord webhooks
 *   are overwhelmingly 2xx/4xx; server-side blips surface to the router)
 */

import { sleep } from "../shared/async";
import { stripAnsi } from "../shared/text";
import type {
  AdapterDeps,
  ChannelAdapter,
  ChannelFailureCode,
  ChannelKind,
  DeliveryReport,
  OutboundMessage,
} from "./types";
import { describeCredential, isHttpsUrl, resolveCredential, type CredentialRef } from "./types";
import {
  clampChannelText,
  deliveryFailure,
  deliveryOk,
  headerValue,
  jsonBody,
  jsonNumberField,
  jsonStringField,
  postJson,
  sanitizeForReport,
  TokenBucket,
  type HttpJsonResponse,
  type HttpOutcome,
} from "./kernel";

/** Where the Discord webhook URL lives (config field → canonical resolver key). */
export const DISCORD_WEBHOOK_URL: CredentialRef = {
  field: "webhook_url",
  canonicalKey: "discord.webhook_url",
};

/** Discord hard content limit for webhook messages. */
export const DISCORD_CONTENT_LIMIT_CHARS = 2000;

/** Local discipline: 5 sends / 5 s window, one extra burst slot. */
const DISCORD_RATE_LIMIT = 5;
const DISCORD_RATE_WINDOW_MS = 5_000;
const DISCORD_RATE_BURST = 1;
/** Max time a send may WAIT for a local rate slot before failing fast. */
const DISCORD_BUCKET_MAX_WAIT_MS = 10_000;
/** Server-asked backoff we are willing to honor once (ms). */
const DISCORD_RETRY_AFTER_MAX_MS = 10_000;
/** Floor for the honored backoff — avoids tight retry loops. */
const DISCORD_RETRY_AFTER_MIN_MS = 250;

const DISCORD_TEST_TEXT = "Work connectivity test — safe to ignore.";

/**
 * Adapter for a Discord incoming webhook.
 *
 * @example
 * ```ts
 * const adapter = new DiscordAdapter({ config, net, clock, secrets });
 * if (adapter.ready()) {
 *   const report = await adapter.send({ channelId: config.id, text: "done" });
 * }
 * ```
 */
export class DiscordAdapter implements ChannelAdapter {
  public readonly id: string;
  public readonly kind: ChannelKind = "discord";
  private readonly deps: AdapterDeps;
  private readonly bucket: TokenBucket;

  constructor(deps: AdapterDeps) {
    this.deps = deps;
    this.id = deps.config.id;
    this.bucket = new TokenBucket({
      name: `discord:${deps.config.id}`,
      limit: DISCORD_RATE_LIMIT,
      windowMs: DISCORD_RATE_WINDOW_MS,
      burst: DISCORD_RATE_BURST,
      maxWaitMs: DISCORD_BUCKET_MAX_WAIT_MS,
      clock: deps.clock,
    });
  }

  /** True when the webhook URL resolves and is an https URL. */
  public ready(): boolean {
    const url = this.resolveWebhookUrl();
    return url !== null && isHttpsUrl(url);
  }

  /**
   * Deliver one message to the webhook.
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
    const url = this.resolveWebhookUrl();
    if (url === null || !isHttpsUrl(url)) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.not_configured",
        `credential ${describeCredential(this.deps.config, DISCORD_WEBHOOK_URL)} did not resolve to an https webhook URL`,
      );
    }

    // Defense in depth: the router already strips ANSI; stripping again is
    // idempotent and keeps the adapter safe when used standalone.
    const content = clampChannelText(stripAnsi(msg.text), DISCORD_CONTENT_LIMIT_CHARS).text;
    const body = jsonBody({ content, allowed_mentions: { parse: [] } });

    const slotAcquired = await this.bucket.acquire(signal);
    if (!slotAcquired) {
      const snap = this.bucket.snapshot();
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.rate_limited",
        `local rate window exhausted (${snap.used}/${snap.capacity} in ${snap.windowMs}ms window); would wait longer than ${DISCORD_BUCKET_MAX_WAIT_MS}ms — failing fast`,
      );
    }

    let outcome = await postJson(this.deps.net, { url, body, signal });
    if (outcome.ok && outcome.response.status === 429) {
      const waitMs = discordRetryAfterMs(outcome.response);
      if (waitMs !== null) {
        if (waitMs > DISCORD_RETRY_AFTER_MAX_MS) {
          return deliveryFailure(
            this.id,
            this.deps.clock,
            durationMs(),
            "channels.rate_limited",
            `Discord asks for ${(waitMs / 1000).toFixed(1)}s of backoff — beyond the ${(DISCORD_RETRY_AFTER_MAX_MS / 1000).toFixed(0)}s budget, failing fast instead of stalling the run`,
          );
        }
        await sleep(Math.max(DISCORD_RETRY_AFTER_MIN_MS, waitMs), signal);
        outcome = await postJson(this.deps.net, { url, body, signal });
      }
    }
    return this.reportFromOutcome(outcome, [url], durationMs());
  }

  /**
   * Round-trip probe: posts a short, clearly-labeled test message through
   * the real send path (rate bucket, 429 handling, error mapping included).
   * Incoming webhooks have no side-effect-free probe endpoint — a test
   * message is visible in the channel by design.
   */
  public test(signal?: AbortSignal): Promise<DeliveryReport> {
    return this.send({ channelId: this.id, text: DISCORD_TEST_TEXT }, signal);
  }

  /** Resolve (and validate) the webhook URL; null when unusable. */
  private resolveWebhookUrl(): string | null {
    const url = resolveCredential(this.deps.config, this.deps.secrets, DISCORD_WEBHOOK_URL);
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
    const { status, json } = outcome.response;
    if (status >= 200 && status < 300) {
      // Webhook success is usually 204 No Content — nothing else to parse.
      return deliveryOk(this.id, this.deps.clock, durationMs, `accepted by Discord (HTTP ${status})`);
    }
    const providerMessage =
      jsonStringField(json, "message") ?? `HTTP ${status} from Discord webhook`;
    return deliveryFailure(
      this.id,
      this.deps.clock,
      durationMs,
      discordFailureCode(status),
      sanitizeForReport(providerMessage, secrets),
    );
  }
}

/** Map a Discord HTTP status to a stable failure code. */
export function discordFailureCode(status: number): ChannelFailureCode {
  if (status === 429) return "channels.rate_limited";
  if (status === 401 || status === 403 || status === 404) {
    return "channels.discord.invalid_webhook";
  }
  if (status >= 400 && status < 500) return "channels.discord.client_error";
  return "channels.discord.server_error";
}

/**
 * Extract Discord's asked-for backoff in ms: body `retry_after` (seconds)
 * first, then `Retry-After` / `X-RateLimit-Reset-After` headers.
 *
 * @returns null when the response carries no usable retry hint
 */
export function discordRetryAfterMs(response: HttpJsonResponse): number | null {
  const fromBody = jsonNumberField(response.json, "retry_after");
  if (fromBody !== undefined && fromBody > 0) {
    return Math.round(fromBody * 1000);
  }
  const headerSeconds = Number.parseFloat(
    headerValue(response.headers, "retry-after") ??
      headerValue(response.headers, "x-ratelimit-reset-after") ??
      "",
  );
  if (Number.isFinite(headerSeconds) && headerSeconds > 0) {
    return Math.round(headerSeconds * 1000);
  }
  return null;
}
