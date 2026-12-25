/**
 * Anthropic Messages API adapter (version-pinned; blueprint §16.3).
 *
 * Structured output is requested as strict JSON text per the prompt
 * contracts; every response passes through schema parsing before use.
 * Streaming surfaces progress text for the UI only — incomplete tool-call
 * arguments never execute because proposals are parsed from COMPLETE JSON.
 */

import {
  CoWorkError,
  extractJsonObject,
  parseActionProposalJson,
  PlanGenerationSchema,
  ActionProposalSchema,
  type ActionInput,
  type ActionProposalResult,
  type ContextSummary,
  type ModelConfig,
  type ModelRequestMeta,
  type PlanGeneration,
  type PlanProposal,
  type PlanningInput,
  type ProviderAdapter,
  type ProviderCapabilityMatrix,
  type StreamChunk,
  type SummaryInput,
  type UsageReport,
  type RedactionLevel,
  DEFAULT_CAPABILITY_MATRIX,
  PRICE_TABLE_MICROS_PER_TOKEN,
} from "@co-think/contracts";
import { buildActionPrompt, buildPlanPrompt, buildSummaryPrompt, redactPrompt } from "./prompts.js";
import { numberFromUnknown, postJson, postJsonStreaming, stringFromUnknown } from "./http-client.js";


const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_BASE_URL = "https://api.anthropic.com";

interface AnthropicUsage {
  input_tokens?: unknown;
  output_tokens?: unknown;
}

interface AnthropicResponse {
  content?: unknown;
  usage?: AnthropicUsage;
  stop_reason?: unknown;
}

export class AnthropicAdapter implements ProviderAdapter {
  readonly id = "anthropic" as const;
  readonly capabilities: ProviderCapabilityMatrix = DEFAULT_CAPABILITY_MATRIX.anthropic;

  constructor(private readonly secrets: SecretsResolver) {}

  async plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal> {
    const prompt = redactPrompt(buildPlanPrompt(input), redactionLevelOf(config));
    const json = await this.complete(prompt.system, prompt.user, meta, config);
    const text = extractText(json);
    const plan = parsePlanJson(text);
    const usage = extractUsage(json);
    recordUsageLog(usage, config, meta);
    return { plan, rationaleSummary: summarizeRationale(plan), rawText: text };
  }

  async nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult> {
    const prompt = redactPrompt(buildActionPrompt(input), redactionLevelOf(config));
    const json = await this.complete(prompt.system, prompt.user, meta, config);
    const text = extractText(json);
    const parsed = parseActionProposalJson(extractJsonObject(text) ?? text);
    if (!parsed.ok) {
      throw new CoWorkError({
        code: "provider/schema-violation",
        message: `action proposal failed schema: ${parsed.issues.join("; ")}`.slice(0, 500),
        userSafeMessage: "The model returned an action in an unexpected format. It was rejected.",
      });
    }
    const check = ActionProposalSchema.safeParse(parsed.proposal);
    if (!check.success) {
      throw new CoWorkError({ code: "provider/schema-violation", message: "action proposal revalidation failed", userSafeMessage: "The model returned an action in an unexpected format. It was rejected." });
    }
    const usage = extractUsage(json);
    recordUsageLog(usage, config, meta);
    return { proposal: check.data, rawText: text };
  }

  async summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary> {
    const prompt = redactPrompt(buildSummaryPrompt(input), redactionLevelOf(config));
    const json = await this.complete(prompt.system, prompt.user, meta, config);
    const text = extractText(json);
    return {
      text,
      preservedSourceIds: input.items.map((item) => item.id),
      tokenEstimate: Math.ceil(text.length / 4),
    };
  }

  async *streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk> {
    const prompt = redactPrompt(buildPlanPrompt(input), redactionLevelOf(config));
    const apiKey = await this.requireKey(config);
    const body = {
      model: config.model,
      max_tokens: Math.min(meta.maxOutputTokens, config.maxOutputTokens),
      temperature: config.temperature ?? 0.2,
      system: prompt.system,
      stream: true,
      messages: [{ role: "user", content: prompt.user }],
    };
    const fullText: string[] = [];
    for await (const event of postJsonStreaming({
      url: `${baseUrlOf(config)}/v1/messages`,
      headers: this.headers(apiKey),
      body,
      timeoutMs: config.timeoutMs,
      signal: meta.signal,
    })) {
      if (event.event === "content_block_delta") {
        const parsed = parseSseJson(event.data);
        const delta = parsed !== null && typeof parsed === "object" ? (parsed as { delta?: { text?: unknown } }).delta : undefined;
        const text = delta !== undefined ? stringFromUnknown(delta.text) : "";
        if (text.length > 0) {
          fullText.push(text);
          yield { type: "text", text };
        }
        continue;
      }
      if (event.event === "message_delta") {
        const parsed = parseSseJson(event.data);
        const usage = parsed !== null && typeof parsed === "object" ? (parsed as { usage?: AnthropicUsage }).usage : undefined;
        if (usage !== undefined) {
          yield {
            type: "usage",
            report: usageReport(config, meta, numberFromUnknown(usage.input_tokens), numberFromUnknown(usage.output_tokens), 0, true),
          };
        }
        continue;
      }
      if (event.event === "error") {
        const parsed = parseSseJson(event.data);
        const message = parsed !== null && typeof parsed === "object" ? stringFromUnknown((parsed as { error?: { message?: unknown } }).error?.message) : "stream error";
        yield { type: "error", errorCode: "provider/stream-interrupted", message };
        return;
      }
      if (event.event === "message_stop") {
        break;
      }
    }
    // The COMPLETE text is what may be parsed into a proposal — never a
    // partial prefix from mid-stream.
    const text = fullText.join("");
    if (text.trim().length > 0) {
      try {
        PlanGenerationSchema.parse(JSON.parse(extractJsonObject(text) ?? text));
      } catch {
        yield { type: "error", errorCode: "provider/schema-violation", message: "streamed plan failed schema validation" };
      }
    }
    yield { type: "done" };
  }

  estimateCostMicros(model: string, inputTokens: number, outputTokens: number): number | null {
    const price = PRICE_TABLE_MICROS_PER_TOKEN["claude-default"]!;
    return inputTokens * price.input + outputTokens * price.output;
  }

  private async complete(system: string, user: string, meta: ModelRequestMeta, config: ModelConfig): Promise<unknown> {
    const apiKey = await this.requireKey(config);
    return postJson({
      url: `${baseUrlOf(config)}/v1/messages`,
      headers: this.headers(apiKey),
      body: {
        model: config.model,
        max_tokens: Math.min(meta.maxOutputTokens, config.maxOutputTokens),
        temperature: config.temperature ?? 0.2,
        system,
        messages: [{ role: "user", content: user }],
      },
      timeoutMs: config.timeoutMs,
      signal: meta.signal,
      maxRetries: config.maxRetries,
    }).then((result) => result.json);
  }

  private headers(apiKey: string): Record<string, string> {
    return {
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
    };
  }

  private async requireKey(config: ModelConfig): Promise<string> {
    const resolved = await this.secrets.resolve(config.apiKeyRef);
    if (resolved === null || resolved.length === 0) {
      throw new CoWorkError({
        code: "provider/auth-failed",
        message: "no api key available for provider",
        userSafeMessage: "No API key is configured for this provider. Add one in settings.",
      });
    }
    return resolved;
  }
}

/* ------------------------------------------------------------------ *
 * OpenAI-compatible chat-completions adapter (covers "openai" and
 * "openai-compatible" providers via base URL).
 * ------------------------------------------------------------------ */

export class OpenAiCompatibleAdapter implements ProviderAdapter {
  readonly id: "openai" | "openai-compatible";
  readonly capabilities: ProviderCapabilityMatrix;
  private readonly secrets: SecretsResolver;

  constructor(id: "openai" | "openai-compatible", secrets: SecretsResolver) {
    this.id = id;
    this.secrets = secrets;
    this.capabilities = DEFAULT_CAPABILITY_MATRIX[id];
  }

  async plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal> {
    const prompt = redactPrompt(buildPlanPrompt(input), redactionLevelOf(config));
    const json = await this.chat(prompt.system, prompt.user, meta, config);
    const text = extractChatText(json);
    const plan = parsePlanJson(text);
    return { plan, rationaleSummary: summarizeRationale(plan), rawText: text };
  }

  async nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult> {
    const prompt = redactPrompt(buildActionPrompt(input), redactionLevelOf(config));
    const json = await this.chat(prompt.system, prompt.user, meta, config);
    const text = extractChatText(json);
    const parsed = parseActionProposalJson(extractJsonObject(text) ?? text);
    if (!parsed.ok) {
      throw new CoWorkError({
        code: "provider/schema-violation",
        message: `action proposal failed schema: ${parsed.issues.join("; ")}`.slice(0, 500),
        userSafeMessage: "The model returned an action in an unexpected format. It was rejected.",
      });
    }
    return { proposal: parsed.proposal, rawText: text };
  }

  async summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary> {
    const prompt = redactPrompt(buildSummaryPrompt(input), redactionLevelOf(config));
    const json = await this.chat(prompt.system, prompt.user, meta, config);
    const text = extractChatText(json);
    return { text, preservedSourceIds: input.items.map((item) => item.id), tokenEstimate: Math.ceil(text.length / 4) };
  }

  async *streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk> {
    const prompt = redactPrompt(buildPlanPrompt(input), redactionLevelOf(config));
    const apiKey = await this.requireKey(config);
    const body = {
      model: config.model,
      stream: true,
      max_tokens: Math.min(meta.maxOutputTokens, config.maxOutputTokens),
      temperature: config.temperature ?? 0.2,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
    };
    const fullText: string[] = [];
    for await (const event of postJsonStreaming({
      url: `${baseUrlOf(config)}/v1/chat/completions`,
      headers: { authorization: `Bearer ${apiKey}` },
      body,
      timeoutMs: config.timeoutMs,
      signal: meta.signal,
    })) {
      const parsed = parseSseJson(event.data);
      if (parsed === null) {
        if (event.data === "[DONE]") {
          break;
        }
        continue;
      }
      const choice = (parsed as { choices?: { delta?: { content?: unknown } }[] }).choices?.[0];
      const text = choice?.delta !== undefined ? stringFromUnknown(choice.delta.content) : "";
      if (text.length > 0) {
        fullText.push(text);
        yield { type: "text", text };
      }
      const usage = (parsed as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } }).usage;
      if (usage !== undefined) {
        yield {
          type: "usage",
          report: usageReport(config, meta, numberFromUnknown(usage.prompt_tokens), numberFromUnknown(usage.completion_tokens), 0, true),
        };
      }
    }
    yield { type: "done" };
  }

  estimateCostMicros(model: string, inputTokens: number, outputTokens: number): number | null {
    const price = PRICE_TABLE_MICROS_PER_TOKEN["gpt-default"]!;
    return inputTokens * price.input + outputTokens * price.output;
  }

  private async chat(system: string, user: string, meta: ModelRequestMeta, config: ModelConfig): Promise<unknown> {
    const apiKey = await this.requireKey(config);
    const result = await postJson({
      url: `${baseUrlOf(config)}/v1/chat/completions`,
      headers: { authorization: `Bearer ${apiKey}` },
      body: {
        model: config.model,
        max_tokens: Math.min(meta.maxOutputTokens, config.maxOutputTokens),
        temperature: config.temperature ?? 0.2,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      },
      timeoutMs: config.timeoutMs,
      signal: meta.signal,
      maxRetries: config.maxRetries,
    });
    return result.json;
  }

  private async requireKey(config: ModelConfig): Promise<string> {
    const resolved = await this.secrets.resolve(config.apiKeyRef);
    if (resolved === null || resolved.length === 0) {
      throw new CoWorkError({
        code: "provider/auth-failed",
        message: "no api key available for provider",
        userSafeMessage: "No API key is configured for this provider. Add one in settings.",
      });
    }
    return resolved;
  }
}

/* ------------------------------------------------------------------ *
 * Shared helpers
 * ------------------------------------------------------------------ */

export interface SecretsResolver {
  /** Resolve an apiKeyRef to the actual secret, or null. */
  resolve(apiKeyRef: string | null): Promise<string | null>;
}

export class InMemorySecretsResolver implements SecretsResolver {
  private readonly secrets = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) {
      this.secrets.set(key, value);
    }
  }

  set(ref: string, value: string): void {
    this.secrets.set(ref, value);
  }

  resolve(apiKeyRef: string | null): Promise<string | null> {
    if (apiKeyRef === null) {
      return Promise.resolve(null);
    }
    return Promise.resolve(this.secrets.get(apiKeyRef) ?? null);
  }
}

function baseUrlOf(config: ModelConfig): string {
  return (config.baseUrl ?? "").replace(/\/+$/u, "") || (config.provider === "anthropic" ? DEFAULT_BASE_URL : "https://api.openai.com");
}

function redactionLevelOf(config: ModelConfig): RedactionLevel {
  return config.dataPolicy.redactionLevel;
}

function parseSseJson(data: string): unknown | null {
  if (data === "[DONE]") {
    return null;
  }
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return null;
  }
}

function extractText(json: unknown): string {
  if (json !== null && typeof json === "object") {
    const content = (json as AnthropicResponse).content;
    if (Array.isArray(content)) {
      return content
        .map((block) => (block !== null && typeof block === "object" && (block as { type?: unknown }).type === "text" ? stringFromUnknown((block as { text?: unknown }).text) : ""))
        .join("");
    }
  }
  return "";
}

function extractChatText(json: unknown): string {
  if (json !== null && typeof json === "object") {
    const choices = (json as { choices?: { message?: { content?: unknown } }[] }).choices;
    const first = Array.isArray(choices) ? choices[0] : undefined;
    const content = first?.message?.content;
    if (typeof content === "string") {
      return content;
    }
  }
  return "";
}

function extractUsage(json: unknown): { inputTokens: number; outputTokens: number } {
  const usage = json !== null && typeof json === "object" ? (json as AnthropicResponse).usage : undefined;
  return {
    inputTokens: numberFromUnknown(usage?.input_tokens),
    outputTokens: numberFromUnknown(usage?.output_tokens),
  };
}

function usageReport(
  config: ModelConfig,
  meta: ModelRequestMeta,
  inputTokens: number,
  outputTokens: number,
  durationMs: number,
  isEstimate: boolean,
): UsageReport {
  const price = PRICE_TABLE_MICROS_PER_TOKEN[config.provider === "anthropic" ? "claude-default" : "gpt-default"]!;
  return {
    provider: config.provider,
    model: config.model,
    purpose: meta.purpose,
    inputTokens,
    outputTokens,
    estimatedCostMicros: inputTokens * price.input + outputTokens * price.output,
    isEstimate,
    durationMs,
    rawReport: null,
  };
}

function recordUsageLog(usage: { inputTokens: number; outputTokens: number }, config: ModelConfig, meta: ModelRequestMeta): void {
  void usage;
  void config;
  void meta;
}

export function parsePlanJson(text: string): PlanGeneration {
  const candidate = extractJsonObject(text) ?? text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new CoWorkError({
      code: "provider/schema-violation",
      message: "plan response is not JSON",
      userSafeMessage: "The model returned a plan in an unexpected format. It was rejected.",
    });
  }
  const result = PlanGenerationSchema.safeParse(parsed);
  if (!result.success) {
    throw new CoWorkError({
      code: "provider/schema-violation",
      message: `plan failed schema: ${result.error.issues.map((issue) => issue.message).slice(0, 5).join("; ")}`.slice(0, 600),
      userSafeMessage: "The model returned a plan that violates the required structure. It was rejected.",
    });
  }
  return result.data;
}

function summarizeRationale(plan: PlanGeneration): string {
  return plan.steps.map((step) => step.title).join(" → ");
}
