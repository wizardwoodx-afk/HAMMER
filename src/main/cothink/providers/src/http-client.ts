/**
 * Shared HTTP plumbing for provider adapters: POST JSON with timeout,
 * status-code mapping, and streamed SSE consumption.
 */

import { CoWorkError, type ErrorCode } from "@co-think/contracts";
import { classifyHttpStatus, DEFAULT_BACKOFF, withRetry, type BackoffPolicy } from "./retry.js";
import { SseParser, type SseEvent } from "./sse.js";

export interface PostJsonOptions {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly maxRetries: number;
  readonly backoff?: BackoffPolicy;
}

export interface PostJsonResult {
  readonly status: number;
  readonly json: unknown;
  readonly durationMs: number;
}

export class ProviderHttpError extends CoWorkError {
  constructor(code: ErrorCode, message: string, userSafeMessage: string, readonly status: number, readonly detailSnippet: string) {
    super({ code, message, userSafeMessage });
    this.name = "ProviderHttpError";
  }
}

export async function postJson(options: PostJsonOptions): Promise<PostJsonResult> {
  return withRetry(
    async (attempt) => {
      const started = Date.now();
      let response: Response;
      try {
        response = await fetch(options.url, {
          method: "POST",
          headers: { "content-type": "application/json", ...options.headers },
          body: JSON.stringify(options.body),
          signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]),
        });
      } catch (error) {
        if (options.signal.aborted) {
          throw new CoWorkError({ code: "common/cancelled", message: "provider request aborted", userSafeMessage: "The request was cancelled." });
        }
        const message = (error as Error).message ?? "network error";
        if (message.includes("aborted") || message.includes("TimeoutError")) {
          throw new CoWorkError({ code: "common/timeout", message: `provider timeout after ${options.timeoutMs}ms`, userSafeMessage: "The model request timed out." });
        }
        throw new CoWorkError({ code: "provider/request-failed", message, userSafeMessage: "The model provider request failed. It can be retried.", retryable: true });
      }
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        const classified = classifyHttpStatus(response.status);
        throw new ProviderHttpError(
          classified.code,
          `provider http ${response.status}`,
          userMessageForStatus(response.status),
          response.status,
          text.slice(0, 400),
        );
      }
      let json: unknown;
      try {
        json = await response.json();
      } catch (error) {
        throw new CoWorkError({ code: "provider/invalid-response", message: `invalid JSON from provider: ${(error as Error).message}`, userSafeMessage: "The provider returned a malformed response." });
      }
      return { status: response.status, json, durationMs: Date.now() - started };
    },
    {
      policy: options.backoff ?? { ...DEFAULT_BACKOFF, maxAttempts: Math.max(1, options.maxRetries + 1) },
      signal: options.signal,
    },
  );
}

function userMessageForStatus(status: number): string {
  if (status === 401 || status === 403) {
    return "The model provider rejected the credentials. Check settings.";
  }
  if (status === 429) {
    return "The model provider is rate-limiting requests. Please retry shortly.";
  }
  if (status === 529 || status === 503) {
    return "The model provider is busy. Please retry shortly.";
  }
  if (status === 400 || status === 413) {
    return "The provider rejected the request (context may be too large).";
  }
  return "The model provider request failed. It can be retried.";
}

export interface StreamJsonOptions {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

/** Stream SSE from a POST endpoint; yields parsed SSE events. */
export async function* postJsonStreaming(options: StreamJsonOptions): AsyncGenerator<SseEvent, void, void> {
  let response: Response;
  try {
    response = await fetch(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...options.headers },
      body: JSON.stringify(options.body),
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]),
    });
  } catch (error) {
    if (options.signal.aborted) {
      throw new CoWorkError({ code: "common/cancelled", message: "stream aborted", userSafeMessage: "The request was cancelled." });
    }
    throw new CoWorkError({ code: "provider/stream-interrupted", message: (error as Error).message, userSafeMessage: "The model stream could not be started.", retryable: true });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const classified = classifyHttpStatus(response.status);
    throw new ProviderHttpError(classified.code, `provider http ${response.status}`, userMessageForStatus(response.status), response.status, text.slice(0, 400));
  }
  if (response.body === null) {
    throw new CoWorkError({ code: "provider/stream-interrupted", message: "empty stream body", userSafeMessage: "The model stream ended unexpectedly." });
  }
  const parser = new SseParser();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      for (const event of parser.push(decoder.decode(value, { stream: true }))) {
        yield event;
      }
    }
    for (const event of parser.finish()) {
      yield event;
    }
  } catch (error) {
    if (options.signal.aborted) {
      throw new CoWorkError({ code: "common/cancelled", message: "stream cancelled", userSafeMessage: "The stream was cancelled." });
    }
    throw new CoWorkError({ code: "provider/stream-interrupted", message: (error as Error).message, userSafeMessage: "The model stream broke midway.", retryable: true });
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // reader already released or errored
    }
  }
}

export function stringFromUnknown(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function numberFromUnknown(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
