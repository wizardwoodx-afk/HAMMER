// Slack adapter — incoming-webhook delivery with basic Block Kit shaping.
/**
 * SlackAdapter (channel kind `"slack"`).
 *
 * Transport: Slack **incoming webhook** — POST to the webhook URL resolved
 * from resolver key `slack.webhook_url` (config field
 * `credentials.webhook_url` may override the reference). Incoming-webhook
 * URLs embed their own credential, so the URL is treated as a secret.
 *
 * Payload: `{ text, blocks? }`. Plain text by default; when the message
 * contains fenced code blocks or a `meta.headline`, it is rendered as basic
 * Block Kit blocks (a `header` block for the headline, `section` blocks for
 * prose and fenced code) — see {@link buildSlackPayload}. `text` always
 * carries the full clamped message as the notification fallback.
 *
 * Rate discipline: per-channel token bucket, 1 send / 1 s window (no burst)
 * — Slack's guidance for webhook posts.
 *
 * Error mapping (HTTP status → stable code):
 * - 403/404/410 → `channels.slack.invalid_webhook` (revoked/rotated URL)
 * - 413 → `channels.slack.payload_too_large`
 * - 429 → `channels.rate_limited` (typed failure, NOT retried: our local
 *   bucket should prevent it; a workspace-level limit is operator business)
 * - other 4xx → `channels.slack.client_error` (typed failure, never retried)
 * - 5xx → ONE retry after ~500 ms, then `channels.slack.server_error`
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
  jsonRecord,
  postJson,
  sanitizeForReport,
  TokenBucket,
  type HttpJsonResponse,
  type HttpOutcome,
} from "./kernel";

/** Where the Slack webhook URL lives (config field → canonical resolver key). */
export const SLACK_WEBHOOK_URL: CredentialRef = {
  field: "webhook_url",
  canonicalKey: "slack.webhook_url",
};

/** Slack caps section text at 3000; we stay under with a safety margin. */
const SLACK_SECTION_LIMIT_CHARS = 2900;
/** Header blocks are capped at 150 characters by Block Kit. */
const SLACK_HEADER_LIMIT_CHARS = 150;
/** We render at most a handful of blocks; the rest is summarized. */
const SLACK_MAX_BLOCKS = 8;

/** Local discipline: 1 send / 1 s, no burst. */
const SLACK_RATE_LIMIT = 1;
const SLACK_RATE_WINDOW_MS = 1_000;
/** Max time a send may WAIT for a local rate slot before failing fast. */
const SLACK_BUCKET_MAX_WAIT_MS = 10_000;
/** Backoff before the single 5xx retry (jittered via backoffDelay). */
const SLACK_5XX_RETRY_BASE_MS = 500;

const SLACK_TEST_TEXT = "Work connectivity test — safe to ignore.";

/** One rendered Block Kit block (header or section — the basic shapes). */
export interface SlackBlock {
  type: "header" | "section";
  text: { type: "plain_text" | "mrkdwn"; text: string };
}

/** Slack incoming-webhook payload: fallback `text` plus optional blocks. */
export interface SlackPayload {
  text: string;
  blocks?: SlackBlock[];
}

/** A stretch of message text: prose between fences, or fenced code. */
interface TextSegment {
  kind: "prose" | "code";
  text: string;
}

/**
 * Split message text at ``` fences into alternating prose/code segments.
 * Even indices are prose, odd indices are code (unclosed fences degrade to
 * a trailing code segment — Slack renders it as a code block, which is the
 * least surprising fallback).
 */
export function splitCodeFences(text: string): TextSegment[] {
  const parts = text.split("```");
  const segments: TextSegment[] = [];
  for (let i = 0; i < parts.length; i++) {
    segments.push({ kind: i % 2 === 0 ? "prose" : "code", text: parts[i] ?? "" });
  }
  return segments;
}

/** Drop a leading language tag line (```ts\n…) from a fenced code segment. */
function stripLanguageTag(code: string): string {
  return code.replace(/^[ \t]*[A-Za-z0-9+#._-]{1,16}\r?\n/, "");
}

/**
 * Shape a message into a Slack payload: plain `{text}` unless the message
 * has fenced code or a headline, in which case basic blocks are rendered.
 *
 * @param rawText - message body (ANSI is stripped here, defense in depth)
 * @param meta - optional hints; `headline` renders as a header block
 * @returns the POST body value (never more than SLACK_MAX_BLOCKS blocks)
 */
export function buildSlackPayload(rawText: string, meta?: Record<string, string>): SlackPayload {
  const text = clampChannelText(stripAnsi(rawText), MAX_MESSAGE_CHARS).text;
  const blocks: SlackBlock[] = [];

  const headline = meta?.headline;
  if (headline !== undefined && headline.trim().length > 0) {
    blocks.push({
      type: "header",
      text: {
        type: "plain_text",
        text: clampChannelText(headline.trim(), SLACK_HEADER_LIMIT_CHARS).text,
      },
    });
  }

  const segments = splitCodeFences(text);
  let deferred = 0;
  for (const segment of segments) {
    if (blocks.length >= SLACK_MAX_BLOCKS) {
      deferred += 1;
      continue;
    }
    if (segment.kind === "code") {
      const code = clampChannelText(
        stripLanguageTag(segment.text).trim(),
        SLACK_SECTION_LIMIT_CHARS - 8,
      ).text;
      blocks.push({
        type: "section",
        text: { type: "mrkdwn", text: "```" + code + "```" },
      });
    } else if (segment.text.trim().length > 0) {
      blocks.push({
        type: "section",
        text: { type: "mrkdwn", text: clampChannelText(segment.text.trim(), SLACK_SECTION_LIMIT_CHARS).text },
      });
    }
  }
  if (deferred > 0 && blocks.length < SLACK_MAX_BLOCKS) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `[… ${deferred} more section(s) not delivered]` },
    });
  }
  if (blocks.length === 0) return { text };
  return { text, blocks };
}

/**
 * Adapter for a Slack incoming webhook.
 *
 * @example
 * ```ts
 * const adapter = new SlackAdapter({ config, net, clock, secrets });
 * const report = await adapter.send({
 *   channelId: config.id,
 *   text: "deploy finished",
 *   meta: { headline: "ops" },
 * });
 * ```
 */
export class SlackAdapter implements ChannelAdapter {
  public readonly id: string;
  public readonly kind: ChannelKind = "slack";
  private readonly deps: AdapterDeps;
  private readonly bucket: TokenBucket;

  constructor(deps: AdapterDeps) {
    this.deps = deps;
    this.id = deps.config.id;
    this.bucket = new TokenBucket({
      name: `slack:${deps.config.id}`,
      limit: SLACK_RATE_LIMIT,
      windowMs: SLACK_RATE_WINDOW_MS,
      maxWaitMs: SLACK_BUCKET_MAX_WAIT_MS,
      clock: deps.clock,
    });
  }

  /** True when the webhook URL resolves and is an https URL. */
  public ready(): boolean {
    const url = this.resolveWebhookUrl();
    return url !== null && isHttpsUrl(url);
  }

  /**
   * Deliver one message; renders blocks, enforces the local 1/1s bucket,
   * retries a 5xx exactly once.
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
    if (url === null) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.not_configured",
        `credential ${describeCredential(this.deps.config, SLACK_WEBHOOK_URL)} did not resolve to an https webhook URL`,
      );
    }

    const payload = buildSlackPayload(msg.text, msg.meta);
    const body = jsonBody(payload);

    const slotAcquired = await this.bucket.acquire(signal);
    if (!slotAcquired) {
      const snap = this.bucket.snapshot();
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.rate_limited",
        `local rate window exhausted (${snap.used}/${snap.capacity} in ${snap.windowMs}ms window); would wait longer than ${SLACK_BUCKET_MAX_WAIT_MS}ms — failing fast`,
      );
    }

    let outcome = await postJson(this.deps.net, { url, body, signal });
    if (outcome.ok && outcome.response.status >= 500 && outcome.response.status < 600) {
      await sleep(backoffDelay(1, SLACK_5XX_RETRY_BASE_MS, SLACK_5XX_RETRY_BASE_MS), signal);
      outcome = await postJson(this.deps.net, { url, body, signal });
    }
    return this.reportFromOutcome(outcome, [url], durationMs());
  }

  /**
   * Round-trip probe through the real send path. Slack incoming webhooks
   * have no probe endpoint — the short test message is visible in the
   * channel by design.
   */
  public test(signal?: AbortSignal): Promise<DeliveryReport> {
    return this.send({ channelId: this.id, text: SLACK_TEST_TEXT }, signal);
  }

  /** Resolve (and validate) the webhook URL; null when unusable. */
  private resolveWebhookUrl(): string | null {
    const url = resolveCredential(this.deps.config, this.deps.secrets, SLACK_WEBHOOK_URL);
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
    const { status } = outcome.response;
    if (status >= 200 && status < 300) {
      // Slack answers "ok" (plain text) for incoming-webhook deliveries.
      return deliveryOk(this.id, this.deps.clock, durationMs, "accepted by Slack (HTTP 200)");
    }
    return deliveryFailure(
      this.id,
      this.deps.clock,
      durationMs,
      slackFailureCode(status),
      sanitizeForReport(slackErrorMessage(outcome.response), secrets),
    );
  }
}

/** Map a Slack HTTP status to a stable failure code. */
export function slackFailureCode(status: number): ChannelFailureCode {
  if (status === 429) return "channels.rate_limited";
  if (status === 403 || status === 404 || status === 410) {
    return "channels.slack.invalid_webhook";
  }
  if (status === 413) return "channels.slack.payload_too_large";
  if (status >= 400 && status < 500) return "channels.slack.client_error";
  return "channels.slack.server_error";
}

/**
 * Extract a human explanation from a Slack webhook error body: JSON
 * `{"error": "..."}` when present, otherwise the raw (short) body text.
 */
export function slackErrorMessage(response: HttpJsonResponse): string {
  const record = jsonRecord(response.json);
  const err = record?.error;
  if (typeof err === "string" && err.length > 0) return err;
  const body = response.bodyText.trim();
  if (body.length > 0) return body;
  return `HTTP ${response.status} from Slack webhook`;
}
