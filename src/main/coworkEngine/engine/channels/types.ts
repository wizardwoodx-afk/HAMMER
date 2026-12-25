// Channel contracts — outbound integration types (Spec §8 channels module).
/**
 * Outbound channel contracts: configuration, messages, reports, the adapter
 * port, and the secret-resolution model. Pure contracts plus the zod schema
 * that guards the shell→engine trust boundary; the shared runtime kernel
 * (token bucket, HTTP wrapper, clamping) lives in `./kernel.ts`.
 *
 * Security model (binding for every adapter in this module):
 * - `ChannelConfig.credentials` maps a semantic field name (e.g.
 *   `"webhook_url"`) to a **vault reference** — e.g. `"discord.webhook_url"`
 *   or `"vault://ops/alerts"` — NEVER to a raw secret. The application shell
 *   injects a {@link SecretResolver} backed by its vault (OS keychain, shell
 *   env, secrets manager); adapters resolve references at send time and keep
 *   resolved values in local variables for the duration of one request only.
 * - Resolved values never appear in {@link DeliveryReport} messages, event
 *   payloads, rate-limit diagnostics, or error strings. Only reference KEY
 *   NAMES are ever surfaced; `sanitizeForReport` (kernel) scrubs accidental
 *   leakage and `safeUrlForLog` (kernel) masks URLs before they reach a
 *   message.
 * - Every outbound body is clamped to a per-provider limit before it leaves
 *   the engine, and every network call is bounded by a 10 s timeout.
 */

import { z } from "zod";
import type { HostCrypto, HostNet, HostTime } from "../host/types";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Supported outbound channel kinds. */
export type ChannelKind = "discord" | "slack" | "telegram" | "webhook";

/**
 * Channel configuration as supplied by the shell.
 *
 * `credentials` values are vault REFERENCES resolved through
 * {@link SecretResolver} — the engine never stores raw secrets (see module
 * doc). `label` and `purpose` are optional, secret-free documentation used
 * by `channelsPromptBlock` to tell the agent when to use the channel.
 */
export const ChannelConfigSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, "channel id must be slug-like"),
  kind: z.enum(["discord", "slack", "telegram", "webhook"]),
  enabled: z.boolean(),
  credentials: z.record(z.string().min(1), z.string()),
  label: z.string().min(1).max(64).optional(),
  purpose: z.string().min(1).max(200).optional(),
});

/** A validated channel configuration. */
export type ChannelConfig = z.infer<typeof ChannelConfigSchema>;

// ---------------------------------------------------------------------------
// Messages, reports, adapters
// ---------------------------------------------------------------------------

/** Module-wide outbound text budget; the router clamps before fan-out. */
export const MAX_MESSAGE_CHARS = 3500;

/** Hard ceiling on every network call the channels module makes. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

/** Report/error messages are single-line and clamped to this length. */
export const MAX_REPORT_MESSAGE_CHARS = 200;

/**
 * One outbound message, addressed to a single channel id.
 *
 * `text` is at most {@link MAX_MESSAGE_CHARS} characters once it reaches an
 * adapter (the router clamps); adapters clamp again to their provider's
 * tighter limit (Discord 2000, Telegram 4096). `meta` carries optional
 * string hints — e.g. `headline` becomes a Slack header block.
 */
export interface OutboundMessage {
  channelId: string;
  text: string;
  meta?: Record<string, string>;
}

/**
 * Result of one delivery attempt. Expected operational failures propagate
 * as values (CONVENTIONS §4) — `ok: false` with a stable `code`.
 * `message` is provider diagnostics, pre-scrubbed: it never contains
 * credential values, only key names.
 */
export interface DeliveryReport {
  channelId: string;
  ok: boolean;
  /** Wall-clock ISO timestamp of completion (injected clock). */
  at: string;
  code?: string;
  message?: string;
  durationMs: number;
}

/** Stable error codes used across the module (see DeliveryReport.code). */
export type ChannelFailureCode =
  | "channels.not_configured"
  | "channels.channel_mismatch"
  | "channels.rate_limited"
  | "channels.network"
  | "channels.timeout"
  | "channels.empty_message"
  | "channels.empty_after_redaction"
  | "channels.unknown_channel"
  | "channels.adapter_crash"
  | "channels.discord.client_error"
  | "channels.discord.invalid_webhook"
  | "channels.discord.server_error"
  | "channels.slack.client_error"
  | "channels.slack.invalid_webhook"
  | "channels.slack.payload_too_large"
  | "channels.slack.server_error"
  | "channels.telegram.client_error"
  | "channels.telegram.invalid_chat"
  | "channels.telegram.invalid_token"
  | "channels.telegram.forbidden"
  | "channels.telegram.server_error"
  | "channels.webhook.rejected"
  | "channels.webhook.unauthorized"
  | "channels.webhook.server_error";

/**
 * A single outbound channel. Adapters NEVER throw from `send`/`test` —
 * every failure path returns a {@link DeliveryReport}; only cooperative
 * cancellation (`AbortError`) may propagate.
 */
export interface ChannelAdapter {
  readonly id: string;
  readonly kind: ChannelKind;
  /** True when every required credential resolves and passes shape checks. */
  ready(): boolean;
  /** Deliver one message; resolves with a report, never rejects (except abort). */
  send(msg: OutboundMessage, signal?: AbortSignal): Promise<DeliveryReport>;
  /** Round-trip probe through the real send path (may post a visible message). */
  test(signal?: AbortSignal): Promise<DeliveryReport>;
}

/** Dependencies every adapter receives (narrow host slices + vault port). */
export interface AdapterDeps {
  config: ChannelConfig;
  /** Egress port — all HTTP flows through here; the shell guards egress. */
  net: HostNet;
  /** Injected clock — timestamps and durations, never `Date.now()`. */
  clock: HostTime;
  /** Vault port — resolves credential references at send time. */
  secrets: SecretResolver;
  /** Crypto port — required only by signing adapters (generic webhook). */
  crypto?: HostCrypto;
}

// ---------------------------------------------------------------------------
// Secret resolution
// ---------------------------------------------------------------------------

/**
 * Vault port implemented by the shell against its secret store.
 *
 * `get` is synchronous: the shell preloads/warms its vault before wiring the
 * engine. Returns `null` for unknown references — a missing secret makes a
 * channel `ready() === false`, it never throws.
 */
export interface SecretResolver {
  get(key: string): string | null;
}

/** Where to find one credential: config field name + canonical resolver key. */
export interface CredentialRef {
  /** Key inside `ChannelConfig.credentials` holding the vault reference. */
  readonly field: string;
  /** Default resolver key used when the config omits the field. */
  readonly canonicalKey: string;
}

/**
 * The resolver key for one credential: the config's reference when present,
 * otherwise the adapter's canonical key. Key names are safe to log.
 */
export function credentialReference(config: ChannelConfig, ref: CredentialRef): string {
  const configured = config.credentials[ref.field];
  if (typeof configured === "string" && configured.trim().length > 0) {
    return configured.trim();
  }
  return ref.canonicalKey;
}

/**
 * Resolve one credential through the vault port.
 *
 * @returns the secret value, or `null` when unresolved (channel not ready).
 * The value must stay in a local variable — never stored, logged, or copied
 * into a report/event.
 */
export function resolveCredential(
  config: ChannelConfig,
  secrets: SecretResolver,
  ref: CredentialRef,
): string | null {
  const value = secrets.get(credentialReference(config, ref));
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

/** Human-safe description of a credential (field + resolver KEY only). */
export function describeCredential(config: ChannelConfig, ref: CredentialRef): string {
  return `"${ref.field}" (resolver key "${credentialReference(config, ref)}")`;
}

/** True when the value is an https URL (egress hygiene sanity check). */
export function isHttpsUrl(value: string): boolean {
  return /^https:\/\/[^\s/$.?#][^\s]*$/i.test(value);
}

// ---------------------------------------------------------------------------
// Router dependencies + event port
// ---------------------------------------------------------------------------

/**
 * `note.appended`-shaped data emitted for EVERY delivery attempt (success
 * and failure). `source` is always `"system"`, `note` is the one-line
 * delivery summary, `textDigest` satisfies the ledger's `Digest16` fragment
 * (8–64 chars). The runtime appends this to the run ledger; the channels
 * module never touches the ledger itself.
 */
export interface ChannelDeliveryNote {
  source: "system";
  textDigest: string;
  note: string;
  /** The raw report the note summarizes, for structured consumers. */
  report: DeliveryReport;
}

/**
 * Event sink supplied by the runtime. `delivery` is called synchronously
 * after each report; it must not throw — a misbehaving sink is recorded via
 * `ChannelRouter.lastSinkFailure` instead of failing message delivery.
 */
export interface ChannelsEvents {
  delivery(note: ChannelDeliveryNote): void;
}

/** Everything the channels module needs from the composition root. */
export interface ChannelsDeps {
  net: HostNet;
  clock: HostTime;
  channels: ChannelConfig[];
  /** Vault port; credentials resolve to nothing without it. */
  secrets: SecretResolver;
  /** Crypto port; optional — HMAC signing (generic webhook) needs it. */
  crypto?: HostCrypto;
  /** Optional event sink fed with note.appended-shaped delivery data. */
  events?: ChannelsEvents;
  /**
   * Optional governance redaction hook injected by the runtime; applied
   * after ANSI stripping and before the module-wide clamp. Default pipeline
   * (no hook): strip ANSI + clamp to {@link MAX_MESSAGE_CHARS}.
   */
  redactBeforeSend?: (text: string) => string;
}
