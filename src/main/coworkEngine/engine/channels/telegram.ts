// Telegram adapter — Bot API sendMessage with Markdown fallback.
/**
 * TelegramAdapter (channel kind `"telegram"`).
 *
 * Transport: Telegram Bot API `POST https://api.telegram.org/bot<token>/sendMessage`
 * with `{ chat_id, text, parse_mode: "Markdown", disable_web_page_preview: true }`.
 * The bot token comes from resolver key `telegram.bot_token`, the chat id
 * from `telegram.chat_id` (config fields `credentials.bot_token` /
 * `credentials.chat_id` may override the references).
 *
 * SECURITY: the token is part of the request URL. It is masked by
 * `safeUrlForLog` before any log/error message, and every string that can
 * reach a report is scrubbed against `[token, url, chatId]` via
 * `sanitizeForReport`. Reports only ever carry resolver KEY names.
 *
 * Legacy `Markdown` parse mode is brittle (unbalanced `*_[` markers make
 * Telegram reject the whole message with 400 "can't parse entities"). When
 * that exact error appears, the adapter retries ONCE with `parse_mode`
 * removed — plain-text delivery beats no delivery (documented fallback).
 *
 * Text is clamped to Telegram's 4096-character limit with an explicit
 * truncation marker before it leaves the engine.
 *
 * Error mapping (body `{ok:false, error_code, description}` preferred over
 * HTTP status → stable code):
 * - 401/404 → `channels.telegram.invalid_token`
 * - 403 → `channels.telegram.forbidden` (bot blocked by the chat)
 * - 400 + "chat not found" → `channels.telegram.invalid_chat`
 * - 429 → `channels.rate_limited` (retry_after surfaced in the message; our
 *   own 1/1s per-chat bucket already enforces Telegram's per-chat guidance)
 * - other 4xx → `channels.telegram.client_error`; 5xx → one retry, then
 *   `channels.telegram.server_error`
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
import { describeCredential, resolveCredential, type CredentialRef } from "./types";
import {
  clampChannelText,
  deliveryFailure,
  deliveryOk,
  jsonBody,
  jsonNumberField,
  jsonRecord,
  jsonStringField,
  postJson,
  sanitizeForReport,
  TokenBucket,
  type HttpJsonResponse,
  type HttpOutcome,
} from "./kernel";

/** Where the bot token lives (config field → canonical resolver key). */
export const TELEGRAM_BOT_TOKEN: CredentialRef = {
  field: "bot_token",
  canonicalKey: "telegram.bot_token",
};

/** Where the chat id lives (config field → canonical resolver key). */
export const TELEGRAM_CHAT_ID: CredentialRef = {
  field: "chat_id",
  canonicalKey: "telegram.chat_id",
};

/** Telegram sendMessage hard limit. */
export const TELEGRAM_TEXT_LIMIT_CHARS = 4096;

/** Shape of a real Telegram bot token: `<numeric id>:<opaque secret>`. */
const TELEGRAM_TOKEN_PATTERN = /^[0-9]{5,}:[A-Za-z0-9_-]{20,}$/;
/** Chat ids are numeric (users/groups, negative for groups) or @channelname. */
const TELEGRAM_CHAT_ID_PATTERN = /^(-?[0-9]{3,}|@[A-Za-z0-9_]{4,})$/;

/** Local discipline: 1 send / 1 s per chat — Telegram's per-chat guidance. */
const TELEGRAM_RATE_LIMIT = 1;
const TELEGRAM_RATE_WINDOW_MS = 1_000;
/** Max time a send may WAIT for a local rate slot before failing fast. */
const TELEGRAM_BUCKET_MAX_WAIT_MS = 10_000;
/** Backoff before the single 5xx retry (jittered via backoffDelay). */
const TELEGRAM_5XX_RETRY_BASE_MS = 500;

const TELEGRAM_TEST_TEXT = "Work connectivity test — safe to ignore.";

/** Body value posted to sendMessage (field order fixed by stableStringify). */
interface TelegramSendPayload {
  chat_id: string;
  text: string;
  parse_mode?: "Markdown";
  disable_web_page_preview: boolean;
}

/**
 * Adapter for a Telegram Bot API chat.
 *
 * @example
 * ```ts
 * const adapter = new TelegramAdapter({ config, net, clock, secrets });
 * const report = await adapter.send({ channelId: config.id, text: "run done" });
 * ```
 */
export class TelegramAdapter implements ChannelAdapter {
  public readonly id: string;
  public readonly kind: ChannelKind = "telegram";
  private readonly deps: AdapterDeps;
  private readonly bucket: TokenBucket;

  constructor(deps: AdapterDeps) {
    this.deps = deps;
    this.id = deps.config.id;
    this.bucket = new TokenBucket({
      name: `telegram:${deps.config.id}`,
      limit: TELEGRAM_RATE_LIMIT,
      windowMs: TELEGRAM_RATE_WINDOW_MS,
      maxWaitMs: TELEGRAM_BUCKET_MAX_WAIT_MS,
      clock: deps.clock,
    });
  }

  /** True when the token and chat id resolve and pass shape checks. */
  public ready(): boolean {
    return this.resolveToken() !== null && this.resolveChatId() !== null;
  }

  /**
   * Deliver one message: Markdown first, plain-text fallback once on a
   * parse error, one retry on 5xx.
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
    const token = this.resolveToken();
    if (token === null) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.not_configured",
        `credential ${describeCredential(this.deps.config, TELEGRAM_BOT_TOKEN)} did not resolve to a well-formed bot token (expected "<numeric id>:<secret>")`,
      );
    }
    const chatId = this.resolveChatId();
    if (chatId === null) {
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.not_configured",
        `credential ${describeCredential(this.deps.config, TELEGRAM_CHAT_ID)} did not resolve to a chat id (numeric id, negative group id, or @channelname)`,
      );
    }

    // SECURITY: the token sits inside the URL — every string derived from
    // this request is scrubbed against [token, url, chatId] below.
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const secrets = [token, url, chatId];
    const payload: TelegramSendPayload = {
      chat_id: chatId,
      text: clampChannelText(stripAnsi(msg.text), TELEGRAM_TEXT_LIMIT_CHARS).text,
      parse_mode: "Markdown",
      disable_web_page_preview: true,
    };

    const slotAcquired = await this.bucket.acquire(signal);
    if (!slotAcquired) {
      const snap = this.bucket.snapshot();
      return deliveryFailure(
        this.id,
        this.deps.clock,
        durationMs(),
        "channels.rate_limited",
        `local rate window exhausted (${snap.used}/${snap.capacity} in ${snap.windowMs}ms window); would wait longer than ${TELEGRAM_BUCKET_MAX_WAIT_MS}ms — failing fast`,
      );
    }

    let outcome = await postJson(this.deps.net, { url, body: jsonBody(payload), signal });

    // Markdown fallback: legacy parse mode rejects unbalanced markers with
    // 400 "can't parse entities" — retry once without parse_mode.
    if (outcome.ok && telegramParseEntityError(outcome.response)) {
      const plain: TelegramSendPayload = { ...payload, parse_mode: undefined };
      outcome = await postJson(this.deps.net, { url, body: jsonBody(plain), signal });
    }

    // One 5xx retry, mirroring the Slack discipline.
    if (outcome.ok && outcome.response.status >= 500 && outcome.response.status < 600) {
      await sleep(backoffDelay(1, TELEGRAM_5XX_RETRY_BASE_MS, TELEGRAM_5XX_RETRY_BASE_MS), signal);
      outcome = await postJson(this.deps.net, { url, body: jsonBody(payload), signal });
    }

    return this.reportFromOutcome(outcome, secrets, durationMs());
  }

  /**
   * Round-trip probe through the real send path — posts a short, clearly
   * labeled message to the configured chat.
   */
  public test(signal?: AbortSignal): Promise<DeliveryReport> {
    return this.send({ channelId: this.id, text: TELEGRAM_TEST_TEXT }, signal);
  }

  /** Resolve and shape-check the bot token; null when unusable. */
  private resolveToken(): string | null {
    const token = resolveCredential(this.deps.config, this.deps.secrets, TELEGRAM_BOT_TOKEN);
    if (token === null) return null;
    return TELEGRAM_TOKEN_PATTERN.test(token) ? token : null;
  }

  /** Resolve and shape-check the chat id; null when unusable. */
  private resolveChatId(): string | null {
    const chatId = resolveCredential(this.deps.config, this.deps.secrets, TELEGRAM_CHAT_ID);
    if (chatId === null) return null;
    return TELEGRAM_CHAT_ID_PATTERN.test(chatId) ? chatId : null;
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
    const record = jsonRecord(json);
    const bodyOk = record?.ok === true;
    if (status >= 200 && status < 300 && bodyOk) {
      // Success shape: {ok: true, result: {message_id, chat, ...}}.
      const messageId = jsonNumberField(jsonRecord(record)?.result, "message_id");
      const suffix = messageId !== undefined ? ` as message ${messageId}` : "";
      return deliveryOk(this.id, this.deps.clock, durationMs, `accepted by Telegram${suffix}`);
    }

    // Telegram failure shape: {ok: false, error_code, description}.
    const description =
      jsonStringField(json, "description") ?? `HTTP ${status} from Telegram`;
    const errorCode = jsonNumberField(json, "error_code") ?? status;
    const retryAfter = telegramRetryAfterSeconds(json);
    const retryNote = retryAfter !== null ? ` (retry after ${retryAfter}s)` : "";
    return deliveryFailure(
      this.id,
      this.deps.clock,
      durationMs,
      telegramFailureCode(errorCode, description),
      sanitizeForReport(`${description}${retryNote}`, secrets),
    );
  }
}

/** True when the response is a 400 Markdown parse-entity rejection. */
export function telegramParseEntityError(response: HttpJsonResponse): boolean {
  if (response.status !== 400) return false;
  const description = jsonStringField(response.json, "description") ?? "";
  return /can't parse entities/i.test(description);
}

/** Extract `parameters.retry_after` (seconds) from a Telegram error body. */
export function telegramRetryAfterSeconds(json: unknown): number | null {
  const parameters = jsonRecord(jsonRecord(json)?.parameters);
  const raw = parameters?.retry_after;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
}

/**
 * Map a Telegram `error_code` (body value preferred, HTTP status fallback)
 * to a stable failure code. `description` disambiguates 400 variants.
 */
export function telegramFailureCode(errorCode: number, description: string): ChannelFailureCode {
  if (errorCode === 401 || errorCode === 404) return "channels.telegram.invalid_token";
  if (errorCode === 403) return "channels.telegram.forbidden";
  if (errorCode === 429) return "channels.rate_limited";
  if (errorCode === 400) {
    if (/chat not found/i.test(description)) return "channels.telegram.invalid_chat";
    return "channels.telegram.client_error";
  }
  if (errorCode >= 500) return "channels.telegram.server_error";
  return "channels.telegram.client_error";
}
