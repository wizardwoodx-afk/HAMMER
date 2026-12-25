// Channel router — registry, fan-out, isolation, health, delivery events.
/**
 * ChannelRouter (Spec §8: outbound integrations the runtime composes).
 *
 * Owns the registry of ENABLED adapters built from `ChannelsDeps.channels`,
 * and provides the three delivery verbs:
 *
 * - `send(channelId | "all", text)` — targeted send or fan-out. Fan-out runs
 *   through `mapWithConcurrency(4)` with PER-CHANNEL FAILURE ISOLATION: one
 *   channel failing (or crashing) never fails the batch — every outcome,
 *   including `channels.adapter_crash`, comes back as a `DeliveryReport`.
 *   Only cooperative cancellation (`AbortError`) propagates.
 * - `broadcast(text)` — alias for `send("all", ...)`.
 * - `testAll()` — one round-trip probe per registered channel.
 *
 * Text safety pipeline (applied once, before fan-out): strip ANSI →
 * `redactBeforeSend` hook when the runtime injected governance redaction →
 * clamp to `MAX_MESSAGE_CHARS` (3500). The default pipeline (no hook) is
 * strip ANSI + clamp.
 *
 * Every delivery attempt — success, failure, or crash — is reported through
 * the optional `events` port as `note.appended`-SHAPED data
 * (`source: "system"`, `note` = delivery summary, `textDigest` = digest of
 * that summary) so the runtime can append it to the run ledger verbatim.
 */

import { mapWithConcurrency } from "../shared/async";
import { assertNever, isAbort, toEngineError, ValidationError, type EngineError } from "../shared/errors";
import { stripAnsi } from "../shared/text";
import type {
  AdapterDeps,
  ChannelAdapter,
  ChannelConfig,
  ChannelsDeps,
  ChannelKind,
  DeliveryReport,
  OutboundMessage,
} from "./types";
import { MAX_MESSAGE_CHARS, type ChannelDeliveryNote } from "./types";
import { clampChannelText, deliveryFailure, fallbackTextDigest } from "./kernel";
import { DiscordAdapter } from "./discord";
import { SlackAdapter } from "./slack";
import { TelegramAdapter } from "./telegram";
import { GenericWebhookAdapter } from "./webhook";

/** Fan-out concurrency for multi-channel sends and test sweeps. */
export const CHANNELS_FANOUT_CONCURRENCY = 4;

/** Per-channel health snapshot returned by {@link ChannelRouter.health}. */
export interface ChannelHealth {
  id: string;
  kind: ChannelKind;
  /** False when the config exists but `enabled: false` (not registered). */
  enabled: boolean;
  /** Adapter readiness — every credential resolves and passes shape checks. */
  ready: boolean;
  /** Optional shell-provided display label (secret-free). */
  label?: string;
  /** Optional shell-provided "when to use" note (secret-free). */
  purpose?: string;
  /** Most recent delivery report, whatever its outcome. */
  lastDelivery?: DeliveryReport;
}

/**
 * Build the adapter for one channel config. Exhaustive over `ChannelKind` —
 * adding a kind is a compile error until a branch is added (assertNever).
 *
 * @throws {ValidationError} never for kind (zod-validated upstream); the
 *   switch is exhaustive at compile time.
 */
export function createAdapterForKind(deps: AdapterDeps): ChannelAdapter {
  switch (deps.config.kind) {
    case "discord":
      return new DiscordAdapter(deps);
    case "slack":
      return new SlackAdapter(deps);
    case "telegram":
      return new TelegramAdapter(deps);
    case "webhook":
      return new GenericWebhookAdapter(deps);
    default:
      return assertNever(deps.config.kind, `Unhandled channel kind: ${String(deps.config.kind)}`);
  }
}

/**
 * The outbound-delivery router. Constructed from `ChannelsDeps` (see
 * `createChannels` for the validated entry point); builds one adapter per
 * ENABLED config. Disabled configs stay visible in `health()` with
 * `enabled: false` but never receive traffic.
 *
 * @example
 * ```ts
 * const router = createChannels({ net, clock, secrets, channels: configs });
 * const reports = await router.send("all", "run r_123 completed");
 * for (const r of reports) if (!r.ok) console.warn(r.channelId, r.code);
 * ```
 */
export class ChannelRouter {
  private readonly deps: ChannelsDeps;
  private readonly adapters: readonly ChannelAdapter[];
  private readonly registered: ReadonlyMap<string, ChannelConfig>;
  private readonly lastDeliveries = new Map<string, DeliveryReport>();
  private sinkFailure: EngineError | null = null;

  constructor(deps: ChannelsDeps) {
    this.deps = deps;
    const registered = new Map<string, ChannelConfig>();
    const adapters: ChannelAdapter[] = [];
    for (const config of deps.channels) {
      if (!config.enabled) continue;
      if (registered.has(config.id)) {
        throw new ValidationError("channels.duplicate_id", `duplicate channel id "${config.id}" in ChannelsDeps.channels`, { id: config.id });
      }
      registered.set(config.id, config);
      adapters.push(
        createAdapterForKind({
          config,
          net: deps.net,
          clock: deps.clock,
          secrets: deps.secrets,
          ...(deps.crypto !== undefined ? { crypto: deps.crypto } : {}),
        }),
      );
    }
    this.registered = registered;
    this.adapters = adapters;
  }

  /** Ids of registered (enabled) channels, in config order. */
  get ids(): string[] {
    return this.adapters.map((a) => a.id);
  }

  /**
   * Most recent failure of the events sink, if any — recorded instead of
   * thrown so a broken observer cannot fail message delivery (CONVENTIONS
   * §4: no silent swallows; the failure stays inspectable here).
   */
  get lastSinkFailure(): EngineError | null {
    return this.sinkFailure;
  }

  /**
   * Send `text` to one channel (`channelId`) or every registered channel
   * (`"all"`). Fan-out is bounded (`mapWithConcurrency(4)`) and isolated:
   * one channel's failure is a report, never a rejected promise.
   *
   * @param target - a registered channel id, or `"all"` for fan-out
   * @param text - outbound text; clamped/scrubbed before any network call
   * @param meta - optional string hints forwarded to adapters
   * @returns one DeliveryReport per addressed channel; an unknown target
   *   yields a single `channels.unknown_channel` report
   * @throws {ValidationError} when `text` is empty (programmer error)
   * @throws {AbortError} when `signal` fires mid-fan-out (reports of already
   *   completed sends are lost to the caller in that case, by design)
   */
  public async send(
    target: string,
    text: string,
    meta?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<DeliveryReport[]> {
    if (typeof text !== "string" || text.trim().length === 0) {
      throw new ValidationError("channels.empty_message", "outbound text must be a non-empty string", { target });
    }
    const selected = this.selectAdapters(target);
    if (selected === null) {
      const report = deliveryFailure(
        target,
        this.deps.clock,
        0,
        "channels.unknown_channel",
        `no enabled channel registered with id "${target}" (known: ${this.ids.join(", ") || "none"})`,
      );
      this.recordAndEmit(report);
      return [report];
    }
    const safeText = this.prepareText(text);
    if (safeText.trim().length === 0) {
      const reports = selected.map((adapter) =>
        deliveryFailure(
          adapter.id,
          this.deps.clock,
          0,
          "channels.empty_after_redaction",
          "text is empty after ANSI stripping and redaction — nothing to deliver",
        ),
      );
      for (const report of reports) this.recordAndEmit(report);
      return reports;
    }
    const reports = await mapWithConcurrency(
      selected,
      CHANNELS_FANOUT_CONCURRENCY,
      (adapter) => this.isolatedSend(adapter, safeText, meta, signal),
      { signal },
    );
    for (const report of reports) this.recordAndEmit(report);
    return reports;
  }

  /** Alias for `send("all", ...)` — deliver to every registered channel. */
  public broadcast(text: string, meta?: Record<string, string>, signal?: AbortSignal): Promise<DeliveryReport[]> {
    return this.send("all", text, meta, signal);
  }

  /**
   * Round-trip probe of every registered channel through each adapter's
   * `test()` (real send path). Same isolation guarantees as `send`.
   */
  public async testAll(signal?: AbortSignal): Promise<DeliveryReport[]> {
    const reports = await mapWithConcurrency(
      this.adapters,
      CHANNELS_FANOUT_CONCURRENCY,
      (adapter) => this.isolatedTest(adapter, signal),
      { signal },
    );
    for (const report of reports) this.recordAndEmit(report);
    return reports;
  }

  /**
   * Health snapshot for every configured channel (enabled AND disabled),
   * in config order. `ready` reflects live credential resolution, so a
   * rotated vault entry flips it to false without reconfiguring anything.
   */
  public health(): ChannelHealth[] {
    const byId = new Map(this.adapters.map((adapter) => [adapter.id, adapter] as const));
    return this.deps.channels.map((config) => {
      const adapter = byId.get(config.id);
      const lastDelivery = this.lastDeliveries.get(config.id);
      return {
        id: config.id,
        kind: config.kind,
        enabled: config.enabled,
        ready: adapter !== undefined ? adapter.ready() : false,
        ...(config.label !== undefined ? { label: config.label } : {}),
        ...(config.purpose !== undefined ? { purpose: config.purpose } : {}),
        ...(lastDelivery !== undefined ? { lastDelivery } : {}),
      };
    });
  }

  /** Registered adapters, in config order (internal + shell diagnostics). */
  get adaptersList(): readonly ChannelAdapter[] {
    return this.adapters;
  }

  /** Resolve the target selector to adapters; null when the id is unknown. */
  private selectAdapters(target: string): ChannelAdapter[] | null {
    if (target === "all") return [...this.adapters];
    const adapter = this.adapters.find((a) => a.id === target);
    return adapter === undefined ? null : [adapter];
  }

  /**
   * Text safety pipeline: strip ANSI (so escapes cannot split redaction
   * patterns or render in chat clients) → governance redaction hook →
   * module-wide clamp.
   */
  private prepareText(text: string): string {
    let out = stripAnsi(text);
    if (this.deps.redactBeforeSend !== undefined) {
      out = this.deps.redactBeforeSend(out);
    }
    return clampChannelText(out, MAX_MESSAGE_CHARS).text;
  }

  /**
   * Run one adapter send, converting ANY throw into a crash report so
   * `mapWithConcurrency` never sees a rejection (its contract rethrows the
   * first item rejection in both modes — isolation must live here).
   * AbortError is the single exception: cooperative cancellation
   * propagates to the caller.
   */
  private async isolatedSend(
    adapter: ChannelAdapter,
    text: string,
    meta: Record<string, string> | undefined,
    signal: AbortSignal | undefined,
  ): Promise<DeliveryReport> {
    const startedAt = this.deps.clock.monotonicMs();
    const msg: OutboundMessage = {
      channelId: adapter.id,
      text,
      ...(meta !== undefined ? { meta } : {}),
    };
    try {
      return await adapter.send(msg, signal);
    } catch (e) {
      if (isAbort(e)) throw e;
      const err = toEngineError(e);
      return deliveryFailure(
        adapter.id,
        this.deps.clock,
        Math.max(0, this.deps.clock.monotonicMs() - startedAt),
        "channels.adapter_crash",
        `adapter threw instead of returning a report: ${err.message}`,
      );
    }
  }

  /** `test()` variant of {@link isolatedSend} with identical guarantees. */
  private async isolatedTest(
    adapter: ChannelAdapter,
    signal: AbortSignal | undefined,
  ): Promise<DeliveryReport> {
    const startedAt = this.deps.clock.monotonicMs();
    try {
      return await adapter.test(signal);
    } catch (e) {
      if (isAbort(e)) throw e;
      const err = toEngineError(e);
      return deliveryFailure(
        adapter.id,
        this.deps.clock,
        Math.max(0, this.deps.clock.monotonicMs() - startedAt),
        "channels.adapter_crash",
        `adapter test threw instead of returning a report: ${err.message}`,
      );
    }
  }

  /** Record the last delivery per channel and emit the note.appended data. */
  private recordAndEmit(report: DeliveryReport): void {
    this.lastDeliveries.set(report.channelId, report);
    const events = this.deps.events;
    if (events === undefined) return;
    const note = this.deliverySummary(report);
    const noteData: ChannelDeliveryNote = {
      source: "system",
      textDigest: this.digestOf(note),
      note,
      report,
    };
    try {
      events.delivery(noteData);
    } catch (e) {
      // WHY: a broken event sink must not fail delivery that already
      // happened; the error is recorded on the router instead of being
      // swallowed silently (inspect via `lastSinkFailure`).
      this.sinkFailure = toEngineError(e);
    }
  }

  /** One-line delivery summary for the note.appended payload. */
  private deliverySummary(report: DeliveryReport): string {
    const kind = this.registered.get(report.channelId)?.kind ?? "unregistered";
    if (report.ok) {
      const tail = report.message !== undefined ? ` — ${report.message}` : "";
      return `channels: "${report.channelId}" (${kind}) delivered in ${report.durationMs}ms${tail}`;
    }
    const code = report.code ?? "unknown_code";
    const tail = report.message !== undefined ? `: ${report.message}` : "";
    return `channels: "${report.channelId}" (${kind}) delivery failed in ${report.durationMs}ms [${code}]${tail}`.trim();
  }

  /**
   * Digest of the summary text for `note.appended.textDigest`: sha256
   * prefix (16 hex) when the crypto port is injected, `contentFingerprint`
   * (13 hex) otherwise — both satisfy the ledger's Digest16 fragment.
   */
  private digestOf(note: string): string {
    const crypto = this.deps.crypto;
    if (crypto !== undefined) return crypto.sha256Hex(note).slice(0, 16);
    return fallbackTextDigest(note);
  }
}
