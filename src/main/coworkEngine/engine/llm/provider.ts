/**
 * Completion transport boundary for the routing layer.
 *
 * This file owns no HTTP client and no provider SDK. It defines the small
 * completion surface the router depends on and delegates the actual provider
 * call to a transport supplied by the application. The engine's standard
 * transport port is adapted onto that surface, so the same credential storage,
 * egress policy and retry configuration used elsewhere behind that port apply
 * here as well.
 */

import type { LlmTransport } from '../host/llm';
import type { ChatMessage } from '../shared/gateway';
import { domainError } from '../shared/wireErrors';
import { err, ok, type Result } from './types';

/** One chat message on the completion wire. */
export interface ProviderMessage {
  readonly role: 'user' | 'assistant' | 'system';
  readonly content: string;
}

/** Transport-level options for one completion. */
export interface RawCompleteOptions {
  readonly maxTokens?: number;
  readonly temperature?: number;
  /** Registry slug forwarded as the model hint. */
  readonly model?: string;
  /** Per-call transport override; falls back to the configured transport. */
  readonly transport?: CompletionTransport;
}

/** Provider output plus token counters. */
export interface RawCompleteResult {
  readonly content: string;
  readonly tokensIn: number;
  readonly tokensOut: number;
}

/** Request passed to a completion transport. */
export interface CompletionRequest {
  readonly messages: ReadonlyArray<ProviderMessage>;
  readonly model?: string;
  readonly maxTokens?: number;
  readonly temperature?: number;
}

/** Result returned by a completion transport. */
export interface CompletionResponse {
  readonly content: string;
  readonly tokensIn?: number;
  readonly tokensOut?: number;
}

/** The thin, locally typed provider interface the completion path depends on. */
export interface CompletionTransport {
  complete(request: CompletionRequest): Promise<CompletionResponse>;
}

/** Retry/timeout tuning for the completion call. */
export interface ProviderRetryOptions {
  readonly attempts?: number;
  readonly backoffMs?: number;
  readonly timeoutMs?: number;
}

interface ProviderState {
  transport: CompletionTransport | null;
  attempts: number;
  backoffMs: number;
  timeoutMs: number;
}

const state: ProviderState = {
  transport: null,
  attempts: 2,
  backoffMs: 1_500,
  timeoutMs: 90_000,
};

/** Set the process-wide default transport used when a call has no override. */
export function setCompletionTransport(transport: CompletionTransport | null): void {
  state.transport = transport;
}

/** Tune retry and timeout behavior (mainly useful for test harnesses). */
export function configureProviderRetry(options: ProviderRetryOptions): void {
  if (typeof options.attempts === 'number' && options.attempts >= 1) {
    state.attempts = Math.floor(options.attempts);
  }
  if (typeof options.backoffMs === 'number' && options.backoffMs >= 0) {
    state.backoffMs = Math.floor(options.backoffMs);
  }
  if (typeof options.timeoutMs === 'number' && options.timeoutMs > 0) {
    state.timeoutMs = Math.floor(options.timeoutMs);
  }
}

/**
 * Adapt the engine's standard transport port onto the local completion port.
 * The application registers a transport implementation here; no provider SDK
 * or network client is constructed in this module.
 */
export function adaptLlmTransport(transport: LlmTransport): CompletionTransport {
  return {
    async complete(request) {
      const messages: ChatMessage[] = request.messages.map((message) => ({
        role: message.role,
        content: message.content,
      }));
      const response = await transport.complete({
        messages,
        model: request.model,
        maxTokens: request.maxTokens,
        temperature: request.temperature,
      });
      return {
        content: response.text,
        tokensIn: response.usage?.inputTokens,
        tokensOut: response.usage?.outputTokens,
      };
    },
  };
}

/** Register the engine's standard transport port as the default transport. */
export function useLlmTransport(transport: LlmTransport): void {
  setCompletionTransport(adaptLlmTransport(transport));
}

function unavailable(message: string) {
  return domainError('MODEL_UNAVAILABLE', message, { retryable: true });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Race a promise against a deadline so a hung transport cannot wedge a run. */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (thrown) => {
        clearTimeout(timer);
        reject(thrown instanceof Error ? thrown : new Error(String(thrown)));
      },
    );
  });
}

/** Rough token estimate when the transport omits counters: chars / 4. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function validateResponse(response: CompletionResponse, messages: ReadonlyArray<ProviderMessage>): RawCompleteResult | null {
  if (typeof response.content !== 'string' || response.content.trim().length === 0) return null;
  const tokensIn = typeof response.tokensIn === 'number' && response.tokensIn > 0
    ? response.tokensIn
    : estimateTokens(messages.map((message) => message.content).join('\n'));
  const tokensOut = typeof response.tokensOut === 'number' && response.tokensOut > 0
    ? response.tokensOut
    : estimateTokens(response.content);
  return { content: response.content, tokensIn, tokensOut };
}

/**
 * Perform one completion through the configured transport.
 *
 * Failures and empty completions are retried once with a short backoff; every
 * exhausted failure becomes a retryable MODEL_UNAVAILABLE error so the router
 * can cool the model down and walk its fallback chain.
 */
export async function rawComplete(
  messages: ReadonlyArray<ProviderMessage>,
  opts: RawCompleteOptions = {},
): Promise<Result<RawCompleteResult>> {
  const transport = opts.transport ?? state.transport;
  if (!transport) return err(unavailable('No completion transport is configured.'));

  const request: CompletionRequest = {
    messages,
    maxTokens: opts.maxTokens,
    temperature: opts.temperature,
    model: opts.model,
  };

  let lastMessage = 'unknown transport failure';
  for (let attempt = 1; attempt <= state.attempts; attempt += 1) {
    try {
      const response = await withTimeout(
        transport.complete(request),
        state.timeoutMs,
        'completion',
      );
      const parsed = validateResponse(response, messages);
      if (parsed !== null) return ok(parsed);
      lastMessage = 'transport returned an empty completion';
    } catch (thrown) {
      lastMessage = thrown instanceof Error ? thrown.message : String(thrown);
    }
    if (attempt < state.attempts && state.backoffMs > 0) await sleep(state.backoffMs);
  }
  return err(unavailable(`completion transport failed after retry: ${lastMessage}`));
}
