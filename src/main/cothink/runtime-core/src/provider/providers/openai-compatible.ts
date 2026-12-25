import { err, ok, ErrorCode, engineError, type Result } from '../../../../kernel/src/foundation.js';
import { ModelCapability, type CompletionRequest, type ModelProvider } from '../model-router.js';
import type { ModelGatewayConfig } from '../../../../kernel/src/config/config.js';
import { redactText } from './redact.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_TOKENS = 1_024;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

interface ChatCompletionWireResponse {
  choices?: ReadonlyArray<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; type?: string };
}

/** OpenAI-compatible chat provider bound to one gateway config. */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly id: string;
  readonly capabilities: readonly (typeof ModelCapability)[keyof typeof ModelCapability][];
  readonly costPerKiloToken: number;
  readonly expectedLatencyMs: number;
  readonly remote: boolean;
  private readonly config: ModelGatewayConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ModelGatewayConfig, fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)) {
    this.config = config;
    this.id = `gateway:${config.id}`;
    this.remote = config.kind !== 'local' && !isLoopback(config.baseUrl ?? '');
    this.capabilities = resolveCapabilities(config);
    this.costPerKiloToken = config.costPerKiloToken ?? defaultCostFor(config.model);
    this.expectedLatencyMs = config.expectedLatencyMs ?? (this.remote ? 900 : 250);
    this.fetchImpl = fetchImpl;
  }

  /** The bound model id (dashboards). */
  get model(): string {
    return this.config.model ?? 'unspecified';
  }

  /** True when a credential is present; keyless gateways stay dormant. */
  get hasCredential(): boolean {
    return typeof this.config.apiKey === 'string' && this.config.apiKey.length > 0;
  }

  async complete(request: CompletionRequest): Promise<Result<string>> {
    if (!this.hasCredential && this.remote) {
      return err(
        engineError(
          'provider',
          ErrorCode.PermissionDenied,
          `gateway "${this.config.id}" has no API key set; supply one via config to use it`,
        ),
      );
    }
    const base = this.config.baseUrl;
    if (!base) {
      return err(engineError('provider', ErrorCode.InvalidInput, `gateway "${this.config.id}" is missing baseUrl`));
    }

    const url = joinUrl(base, 'chat/completions');
    const body = JSON.stringify({
      model: this.config.model ?? 'default',
      messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
      temperature: clampRange(request.temperature ?? 0.4, 0, 2),
      max_tokens: request.maxTokens ?? this.config.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream: false,
    });
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(this.config.headers ?? {}),
    };
    if (this.config.apiKey) {
      headers['authorization'] = `Bearer ${this.config.apiKey}`;
    }

    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxAttempts = 2;
    let lastFailure: string = 'unknown';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!response.ok) {
          const text = await response.text().catch(() => '');
          lastFailure = `HTTP ${response.status}: ${redactText(text.slice(0, 300))}`;
          if (RETRYABLE_STATUS.has(response.status) && attempt < maxAttempts) {
            await sleep(backoffMs(attempt));
            continue;
          }
          return err(
            engineError(
              'provider',
              response.status === 401 || response.status === 403
                ? ErrorCode.PermissionDenied
                : response.status === 429
                  ? ErrorCode.Exhausted
                  : ErrorCode.Unavailable,
              `gateway "${this.config.id}" rejected the request (${lastFailure})`,
            ),
          );
        }

        const parsed = (await response.json().catch(() => null)) as ChatCompletionWireResponse | null;
        if (!parsed) {
          return err(engineError('provider', ErrorCode.Unavailable, `gateway "${this.config.id}" returned malformed JSON`));
        }
        if (parsed.error) {
          return err(
            engineError('provider', ErrorCode.Unavailable, `gateway "${this.config.id}" error: ${redactText(parsed.error.message ?? 'unknown')}`),
          );
        }
        const choice = parsed.choices?.[0]?.message?.content;
        if (typeof choice !== 'string' || choice.length === 0) {
          return err(engineError('provider', ErrorCode.Unavailable, `gateway "${this.config.id}" returned no content`));
        }
        return ok(choice);
      } catch (error) {
        clearTimeout(timer);
        const message = error instanceof Error ? error.message : String(error);
        lastFailure = message.includes('abort') ? `timeout after ${timeoutMs}ms` : message;
        if (attempt < maxAttempts) {
          await sleep(backoffMs(attempt));
          continue;
        }
      }
    }

    return err(
      engineError('provider', ErrorCode.Unavailable, `gateway "${this.config.id}" failed: ${redactText(lastFailure)}`),
    );
  }
}

/** Resolve capability tags from config, with sane model-name heuristics. */
function resolveCapabilities(config: ModelGatewayConfig): readonly (typeof ModelCapability)[keyof typeof ModelCapability][] {
  if (config.capabilities && config.capabilities.length > 0) {
    const valid: (typeof ModelCapability)[keyof typeof ModelCapability][] = [];
    for (const tag of config.capabilities) {
      if (tag === 'fast' || tag === 'deep' || tag === 'vision' || tag === 'audio' || tag === 'long_context' || tag === 'cheap') {
        valid.push(tag);
      }
    }
    if (valid.length > 0) return valid;
  }
  const model = (config.model ?? '').toLowerCase();
  const caps: (typeof ModelCapability)[keyof typeof ModelCapability][] = [ModelCapability.Fast, ModelCapability.Deep];
  if (/vision|vl|4o|omni|multimodal/.test(model)) caps.push(ModelCapability.Vision);
  if (/audio|whisper|tts/.test(model)) caps.push(ModelCapability.Audio);
  if (/long|128k|200k|1m|gemini/.test(model)) caps.push(ModelCapability.LongContext);
  if (config.costPerKiloToken !== undefined && config.costPerKiloToken <= 0.5) caps.push(ModelCapability.Cheap);
  return caps;
}

function defaultCostFor(model: string | undefined): number {
  if (!model) return 4;
  const lower = model.toLowerCase();
  if (/mini|flash|haiku|small|lite/.test(lower)) return 1;
  if (/opus|ultra|large/.test(lower)) return 12;
  return 4;
}

function isLoopback(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  } catch {
    return false;
  }
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path}`;
}

function clampRange(value: number, lo: number, hi: number): number {
  if (Number.isNaN(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

function backoffMs(attempt: number): number {
  return Math.min(2_000, 250 * Math.pow(3, attempt - 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
