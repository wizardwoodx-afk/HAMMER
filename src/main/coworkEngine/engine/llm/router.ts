/**
 * LLM router: role-based model resolution, failover, metering and JSON mode.
 *
 * The factory wires an injected model store and a completion transport into a
 * small facade. All operations return Result values; nothing throws across the
 * boundary.
 */

import type { JsonRecordStore, LlmModelFilter, LlmModelRecord } from '../../storage/persistencePorts';
import type { LlmModelView, LlmUsage } from '../shared/apiContracts';
import { MODEL_AVAILABILITIES, MODEL_ROLES } from '../shared/domainConstants';
import type { ModelAvailability, ModelRole } from '../shared/domainConstants';
import { domainError } from '../shared/wireErrors';
import { completionCache } from './cache';
import {
  MODEL_SEEDS,
  ROLE_FALLBACK_CHAINS,
  computeCallCostMicros,
  modelViewFromRecord,
  seedToModelRecord,
} from './models';
import { rawComplete, type CompletionTransport, type ProviderMessage } from './provider';
import { recordTelemetry } from './telemetry';
import { err, ok, type Result } from './types';

/** Input to a routed completion. */
export interface CompleteInput {
  readonly messages: ReadonlyArray<ProviderMessage>;
  readonly role: ModelRole;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly runId?: string | null;
}

/** Result of a routed completion. */
export interface CompleteResult {
  readonly content: string;
  readonly usage: LlmUsage;
  readonly model: string;
}

/** Input to a strict JSON completion. */
export interface CompleteJsonInput {
  readonly messages: ReadonlyArray<ProviderMessage>;
  readonly schemaHint: string;
  readonly role: ModelRole;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly runId?: string | null;
}

/** Result of a strict JSON completion. */
export interface CompleteJsonResult<T> {
  readonly parsed: T | null;
  readonly content: string;
  readonly usage: LlmUsage;
}

/** Hook for recording spend against a run in the application's budget system. */
export type LlmMeter = (
  runId: string,
  costUsdMicros: number,
  tokensIn: number,
  tokensOut: number,
) => void | Promise<void>;

/** Everything the router needs from the application. */
export interface LlmDeps {
  readonly models: JsonRecordStore<LlmModelRecord, LlmModelFilter>;
  readonly transport: CompletionTransport;
  readonly meter?: LlmMeter;
}

/** Routed completion facade returned by `createLlm`. */
export interface LlmEngine {
  complete(input: CompleteInput): Promise<Result<CompleteResult>>;
  completeJson<T>(input: CompleteJsonInput): Promise<Result<CompleteJsonResult<T>>>;
  listModels(): Promise<Result<LlmModelView[]>>;
  setModelAvailability(slug: string, availability: ModelAvailability): Promise<Result<LlmModelView>>;
  ensureModelsSeeded(): Promise<Result<{ seeded: boolean }>>;
  resolveModel(role: ModelRole): Promise<Result<LlmModelView>>;
  resolveRoute(): Promise<Result<{ planner: string; synthesizer: string; parser: string }>>;
}

const COOLDOWN_MS = 5 * 60 * 1000;
const MAX_FAILOVER_CANDIDATES = 4;

interface CooldownEntry {
  readonly until: number;
  readonly reason: string;
}

const cooldowns = new Map<string, CooldownEntry>();

function markCooldown(slug: string, reason: string): void {
  cooldowns.set(slug, { until: Date.now() + COOLDOWN_MS, reason });
}

/** Whether a model is currently in its post-failure cooldown window. */
export function inCooldown(slug: string): boolean {
  const entry = cooldowns.get(slug);
  if (!entry) return false;
  if (Date.now() >= entry.until) {
    cooldowns.delete(slug);
    return false;
  }
  return true;
}

/** Snapshot of active cooldown windows, keyed by slug. */
export function activeCooldowns(): ReadonlyArray<{ slug: string; secondsLeft: number; reason: string }> {
  const now = Date.now();
  return [...cooldowns.entries()]
    .filter(([, entry]) => entry.until > now)
    .map(([slug, entry]) => ({
      slug,
      secondsLeft: Math.ceil((entry.until - now) / 1000),
      reason: entry.reason,
    }));
}

/** Clear all cooldown windows (tests and registry refresh). */
export function clearCooldowns(): void {
  cooldowns.clear();
}

/** Validate a role string at an API boundary. */
export function isModelRole(value: string): value is ModelRole {
  return (MODEL_ROLES as readonly string[]).includes(value);
}

/**
 * Extract the first balanced {...} or [...] block, skipping braces inside
 * double-quoted strings and honoring backslash escapes.
 */
export function extractJsonBlock<T>(text: string): T | null {
  let start = -1;
  let open = '{';
  let close = '}';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (start === -1) {
      if (ch === '{' || ch === '[') {
        start = i;
        open = ch;
        close = ch === '{' ? '}' : ']';
        depth = 1;
      }
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1)) as T;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fence = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return fence ? fence[1] ?? trimmed : trimmed;
}

function appendJsonInstruction(messages: ReadonlyArray<ProviderMessage>, schemaHint: string): ProviderMessage[] {
  const instruction =
    '\n\nCRITICAL OUTPUT FORMAT: respond with ONLY one valid JSON value that matches this schema — ' +
    `no prose before or after, no markdown fences, no commentary.\nSchema: ${schemaHint}\n` +
    'If the request cannot be fulfilled, respond with exactly {}.';
  const copy = messages.map((message) => ({ role: message.role, content: message.content }));
  const firstSystem = copy.findIndex((message) => message.role === 'system');
  if (firstSystem >= 0) {
    const system = copy[firstSystem];
    if (system) copy[firstSystem] = { role: 'system', content: system.content + instruction };
    return copy;
  }
  return [{ role: 'system', content: `You are a precise JSON-producing assistant.${instruction}` }, ...copy];
}

async function meterUsage(
  deps: LlmDeps,
  runId: string | null,
  model: LlmModelView,
  tokensIn: number,
  tokensOut: number,
  costUsdMicros: number,
): Promise<void> {
  recordTelemetry(runId, 'token_usage', {
    model: model.slug,
    tokensIn,
    tokensOut,
    costUsdMicros,
  });
  recordTelemetry(runId, 'cost', {
    model: model.slug,
    costUsdMicros,
    inputPricePerMTokensMicros: model.inputPricePerMTokensMicros,
    outputPricePerMTokensMicros: model.outputPricePerMTokensMicros,
  });
  if (runId === null || deps.meter === undefined) return;
  try {
    await deps.meter(runId, costUsdMicros, tokensIn, tokensOut);
  } catch {
    // Metering must never break a completion; counters are additive.
  }
}

/** Create a routed LLM facade over the injected ports. */
export function createLlm(deps: LlmDeps): LlmEngine {
  if (!deps || !deps.models || !deps.transport) {
    throw new Error('createLlm requires a model store and a completion transport');
  }

  let seeded = false;

  async function ensureModelsSeeded(): Promise<Result<{ seeded: boolean }>> {
    try {
      for (const seed of MODEL_SEEDS) {
        const existing = await deps.models.get(seed.slug);
        const record = seedToModelRecord(seed);
        // An operator may have disabled a model; re-seeding must not re-enable it.
        await deps.models.upsert(existing ? { ...record, enabled: existing.enabled } : record);
      }
      seeded = true;
      return ok({ seeded: true });
    } catch (thrown) {
      return err(domainError('INTERNAL', `model seeding failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`, { retryable: true }));
    }
  }

  async function ensureSeededLazy(): Promise<void> {
    if (seeded) return;
    try {
      if ((await deps.models.count()) >= MODEL_SEEDS.length) {
        seeded = true;
        return;
      }
      await ensureModelsSeeded();
    } catch {
      // Seeding is best-effort; resolution fails loudly if the store stays empty.
    }
  }

  async function availableRows(): Promise<LlmModelRecord[]> {
    await ensureSeededLazy();
    return deps.models.list({ enabled: true });
  }

  async function resolveModel(role: ModelRole): Promise<Result<LlmModelView>> {
    const rows = await availableRows();
    if (rows.length === 0) {
      return err(domainError('MODEL_UNAVAILABLE', `No available model for role '${role}'.`, { retryable: true }));
    }
    let views = rows.map(modelViewFromRecord).filter((view) => !inCooldown(view.slug));
    if (views.length === 0) views = rows.map(modelViewFromRecord);
    const roleDefault = views.find((view) => view.primaryRole === role && view.isDefault);
    if (roleDefault) return ok(roleDefault);
    const roleMatch = views.find((view) => view.primaryRole === role);
    if (roleMatch) return ok(roleMatch);
    const bySlug = new Map(views.map((view) => [view.slug, view]));
    for (const slug of ROLE_FALLBACK_CHAINS[role]) {
      const candidate = bySlug.get(slug);
      if (candidate) return ok(candidate);
    }
    const anyDefault = views.find((view) => view.isDefault);
    if (anyDefault) return ok(anyDefault);
    const fallback = views[0];
    return fallback ? ok(fallback) : err(domainError('MODEL_UNAVAILABLE', `No model for role '${role}'.`, { retryable: true }));
  }

  async function resolveRoute(): Promise<Result<{ planner: string; synthesizer: string; parser: string }>> {
    const [planner, synthesizer, parser] = await Promise.all([
      resolveModel('planner'),
      resolveModel('synthesizer'),
      resolveModel('parser'),
    ]);
    if (!planner.ok) return err(planner.error);
    if (!synthesizer.ok) return err(synthesizer.error);
    if (!parser.ok) return err(parser.error);
    return ok({ planner: planner.value.slug, synthesizer: synthesizer.value.slug, parser: parser.value.slug });
  }

  async function candidateChain(role: ModelRole): Promise<LlmModelView[]> {
    const chain: LlmModelView[] = [];
    const push = (view: LlmModelView): void => {
      if (!chain.some((item) => item.slug === view.slug)) chain.push(view);
    };
    const primary = await resolveModel(role);
    if (primary.ok) push(primary.value);
    const rows = await availableRows();
    const bySlug = new Map(rows.map(modelViewFromRecord).map((view) => [view.slug, view]));
    for (const slug of ROLE_FALLBACK_CHAINS[role]) {
      const candidate = bySlug.get(slug);
      if (candidate && !inCooldown(slug)) push(candidate);
    }
    for (const view of bySlug.values()) {
      if (chain.length >= MAX_FAILOVER_CANDIDATES) break;
      if (!inCooldown(view.slug)) push(view);
    }
    return chain.slice(0, MAX_FAILOVER_CANDIDATES);
  }

  async function completeUncached(input: CompleteInput): Promise<Result<CompleteResult>> {
    if (input.messages.length === 0) {
      return err(domainError('INVALID_INPUT', 'complete requires at least one message'));
    }
    const candidates = await candidateChain(input.role);
    if (candidates.length === 0) {
      return err(domainError('MODEL_UNAVAILABLE', `No model candidates for role '${input.role}'.`, { retryable: true }));
    }
    let lastError = domainError('MODEL_UNAVAILABLE', 'No transport attempt was made.', { retryable: true });
    for (const model of candidates) {
      const raw = await rawComplete(input.messages, {
        maxTokens: input.maxTokens,
        temperature: input.temperature,
        model: model.slug,
        transport: deps.transport,
      });
      if (raw.ok) {
        const costUsdMicros = computeCallCostMicros(
          model.inputPricePerMTokensMicros,
          model.outputPricePerMTokensMicros,
          raw.value.tokensIn,
          raw.value.tokensOut,
        );
        await meterUsage(deps, input.runId ?? null, model, raw.value.tokensIn, raw.value.tokensOut, costUsdMicros);
        return ok({
          content: raw.value.content,
          usage: {
            tokensIn: raw.value.tokensIn,
            tokensOut: raw.value.tokensOut,
            costUsdMicros,
            model: model.slug,
          },
          model: model.slug,
        });
      }
      lastError = raw.error;
      markCooldown(model.slug, raw.error.message);
      recordTelemetry(input.runId ?? null, 'model_failover', {
        from: model.slug,
        role: input.role,
        reason: raw.error.message,
      });
    }
    return err(lastError);
  }

  async function complete(input: CompleteInput): Promise<Result<CompleteResult>> {
    return completionCache.wrap(input, () => completeUncached(input));
  }

  async function completeJson<T>(input: CompleteJsonInput): Promise<Result<CompleteJsonResult<T>>> {
    const response = await complete({
      messages: appendJsonInstruction(input.messages, input.schemaHint),
      role: input.role,
      maxTokens: input.maxTokens,
      temperature: input.temperature,
      runId: input.runId,
    });
    if (!response.ok) return err(response.error);
    const parsed = extractJsonBlock<T>(stripCodeFences(response.value.content));
    return ok({ parsed, content: response.value.content, usage: response.value.usage });
  }

  async function listModels(): Promise<Result<LlmModelView[]>> {
    try {
      await ensureSeededLazy();
      const views = (await deps.models.list()).map(modelViewFromRecord);
      views.sort((a, b) => {
        if (a.primaryRole !== b.primaryRole) return a.primaryRole.localeCompare(b.primaryRole);
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.slug.localeCompare(b.slug);
      });
      return ok(views);
    } catch (thrown) {
      return err(domainError('INTERNAL', `model listing failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`, { retryable: true }));
    }
  }

  async function setModelAvailability(
    slug: string,
    availability: ModelAvailability,
  ): Promise<Result<LlmModelView>> {
    if (!MODEL_AVAILABILITIES.includes(availability)) {
      return err(domainError('INVALID_INPUT', `Invalid availability '${availability}'`, { details: { field: 'availability' } }));
    }
    try {
      const existing = await deps.models.get(slug);
      if (!existing) return err(domainError('NOT_FOUND', `Model '${slug}' was not found.`, { details: { slug } }));
      const updated = {
        ...existing,
        enabled: availability === 'available',
        updatedAt: new Date().toISOString(),
      };
      await deps.models.upsert(updated);
      if (availability === 'available') cooldowns.delete(slug);
      return ok({ ...modelViewFromRecord(updated), availability });
    } catch (thrown) {
      return err(domainError('INTERNAL', `availability update failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`, { retryable: true }));
    }
  }

  return {
    complete,
    completeJson,
    listModels,
    setModelAvailability,
    ensureModelsSeeded,
    resolveModel,
    resolveRoute,
  };
}
