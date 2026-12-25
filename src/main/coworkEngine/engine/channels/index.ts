// Channels module public surface — outbound integrations (Spec §8).
/**
 * The channels module: outbound delivery to Discord, Slack, Telegram and
 * signed generic webhooks. Standalone by design — the runtime composes it
 * optionally; it imports nothing from other feature modules, only from
 * `../shared`, `../host` and its own files.
 *
 * Composition entry point: `createChannels(deps)` builds a validated
 * `ChannelRouter`; `channelsPromptBlock(router)` renders a compact prompt
 * block describing the READY channels (empty string when none are).
 *
 * Security recap (full model in `./types.ts`): credentials are vault
 * references resolved through the shell's `SecretResolver` at send time;
 * resolved values never reach logs, events or reports; every body is
 * clamped; every network call is timeout-bounded.
 */

import { ValidationError } from "../shared/errors";
import type { ChannelHealth, ChannelRouter } from "./router";
import { ChannelRouter as RouterImpl } from "./router";
import type { ChannelsDeps, ChannelKind } from "./types";
import { ChannelConfigSchema, MAX_MESSAGE_CHARS } from "./types";

// -- contracts (./types) --------------------------------------------------------
export type {
  AdapterDeps,
  ChannelAdapter,
  ChannelConfig,
  ChannelDeliveryNote,
  ChannelsDeps,
  ChannelsEvents,
  ChannelFailureCode,
  ChannelKind,
  CredentialRef,
  DeliveryReport,
  OutboundMessage,
  SecretResolver,
} from "./types";
export {
  ChannelConfigSchema,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_MESSAGE_CHARS,
  MAX_REPORT_MESSAGE_CHARS,
  credentialReference,
  describeCredential,
  isHttpsUrl,
  resolveCredential,
} from "./types";

// -- shared adapter kernel (./kernel) ---------------------------------------------
export type { HttpJsonRequest, HttpJsonResponse, HttpOutcome, TokenBucketOptions } from "./kernel";
export {
  TokenBucket,
  clampChannelText,
  deliveryFailure,
  deliveryOk,
  fallbackTextDigest,
  headerValue,
  jsonBody,
  jsonNumberField,
  jsonRecord,
  jsonStringField,
  postJson,
  safeUrlForLog,
  sanitizeForReport,
} from "./kernel";

// -- adapters -------------------------------------------------------------------
export { DiscordAdapter, DISCORD_WEBHOOK_URL, DISCORD_CONTENT_LIMIT_CHARS, discordFailureCode, discordRetryAfterMs } from "./discord";
export type { SlackBlock, SlackPayload } from "./slack";
export { SLACK_WEBHOOK_URL, SlackAdapter, buildSlackPayload, slackErrorMessage, slackFailureCode, splitCodeFences } from "./slack";
export { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_TEXT_LIMIT_CHARS, TelegramAdapter, telegramFailureCode, telegramParseEntityError, telegramRetryAfterSeconds } from "./telegram";
export type { WebhookEnvelope } from "./webhook";
export { GenericWebhookAdapter, WEBHOOK_SECRET, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_URL, webhookFailureCode } from "./webhook";

// -- router ----------------------------------------------------------------------
export type { ChannelHealth } from "./router";
export { CHANNELS_FANOUT_CONCURRENCY, ChannelRouter, createAdapterForKind } from "./router";

// -- composition -------------------------------------------------------------------

/**
 * Build the channel router from shell-provided dependencies. Every config
 * is validated at this boundary (CONVENTIONS §6: Zod at trust boundaries);
 * invalid configs fail fast with the offending index and issue path.
 *
 * @param deps - host ports, clock, configs, vault resolver and optional
 *   event sink / redaction hook / crypto port
 * @returns a ready `ChannelRouter` (registry of enabled adapters)
 * @throws {ValidationError} when any config fails `ChannelConfigSchema`
 * @example
 * ```ts
 * const router = createChannels({
 *   net: host.net,
 *   clock: host.time,
 *   secrets: vaultResolver,
 *   channels: [
 *     { id: "ops", kind: "discord", enabled: true, credentials: {} },
 *   ],
 * });
 * ```
 */
export function createChannels(deps: ChannelsDeps): ChannelRouter {
  const validated = deps.channels.map((raw, index) => {
    const parsed = ChannelConfigSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue === undefined ? "?" : issue.path.map(String).join(".");
      const detail = issue === undefined ? "invalid channel config" : issue.message;
      throw new ValidationError(
        "channels.invalid_config",
        `channels[${index}] failed validation at "${path}": ${detail}`,
        {
          index,
          id: typeof raw?.id === "string" ? raw.id : undefined,
          issues: parsed.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
        },
      );
    }
    return parsed.data;
  });
  return new RouterImpl({ ...deps, channels: validated });
}

/** Default "when to use" guidance per channel kind (secret-free). */
export const CHANNEL_KIND_USAGE: Record<ChannelKind, string> = {
  discord: "team chat — run summaries, blockers, decisions",
  slack: "workspace chat — status updates and approval pings",
  telegram: "direct mobile — urgent, time-sensitive alerts",
  webhook: "machine endpoint — signed delivery to an external service",
};

/**
 * Compact prompt block describing the READY outbound channels (id, kind,
 * optional label, and when to use it — config `purpose` overrides the
 * kind default). Returns an EMPTY string when no adapter is ready, so the
 * runtime can splice the result unconditionally.
 *
 * @param router - the router to describe
 * @returns a markdown block ending in a newline, or `""`
 * @example
 * ```ts
 * const block = channelsPromptBlock(router);
 * if (block) context.push(block);
 * ```
 */
export function channelsPromptBlock(router: ChannelRouter): string {
  const ready: ChannelHealth[] = router.health().filter((h) => h.enabled && h.ready);
  if (ready.length === 0) return "";
  const lines: string[] = [
    "## Outbound channels",
    "The runtime can deliver outbound messages through these channels (the operator sends on your behalf; you cannot call them directly):",
  ];
  for (const channel of ready) {
    const purpose = channel.purpose ?? CHANNEL_KIND_USAGE[channel.kind];
    const label = channel.label !== undefined ? ` (${channel.label})` : "";
    lines.push(`- \`${channel.id}\` — ${channel.kind}${label}: use for ${purpose}.`);
  }
  lines.push(
    `Outbound text is scrubbed (ANSI stripped, secrets redacted) and clamped to ${MAX_MESSAGE_CHARS} characters before delivery; a failure on one channel never blocks the others.`,
  );
  return `${lines.join("\n")}\n`;
}
