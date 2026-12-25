/**
 * HTTP plumbing for provider clients: fetch with timeout/abort, SSE stream
 * parser (works on both Anthropic `text/event-stream` and OpenAI-style
 * chunked deltas), and JSON error normalization.
 */
import { ModelClientError } from '../../core/errors/index.js';

/** Provider-agnostic wire request. */
export interface HttpFetchArgs {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Combined abort: external signal + timeout. */
export async function fetchWithTimeout(args: HttpFetchArgs & { fetchFn?: typeof fetch }): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), args.timeoutMs);
  const onAbort = () => ctrl.abort(args.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
  if (args.signal) {
    if (args.signal.aborted) onAbort();
    else args.signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const doFetch = args.fetchFn ?? fetch;
    return await doFetch(args.url, {
      method: 'POST',
      headers: args.headers,
      body: args.body,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
    args.signal?.removeEventListener('abort', onAbort);
  }
}

/** Throw a typed ModelClientError from a non-2xx response. */
export async function assertOk(res: Response, provider: string): Promise<void> {
  if (res.ok) return;
  let detail = '';
  let providerCode: string | undefined;
  try {
    const bodyText = await res.text();
    try {
      const parsed = JSON.parse(bodyText) as { error?: { message?: string; code?: string } | string };
      const err = parsed.error;
      if (typeof err === 'string') detail = err;
      else {
        detail = err?.message ?? bodyText.slice(0, 400);
        providerCode = err?.code;
      }
    } catch {
      detail = bodyText.slice(0, 400);
    }
  } catch {
    detail = res.statusText;
  }
  throw new ModelClientError(
    `${provider} request failed with status ${res.status}: ${detail}`,
    { status: res.status, providerCode, details: { provider } },
  );
}

/** A parsed SSE event. */
export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Incremental SSE parser per the WHATWG event-stream spec subset used by
 * providers: `event:`/`data:` fields, multi-line data joined with \n,
 * blank line dispatches the event, lines starting with `:` are comments.
 */
export class SseParser {
  private buffer = '';
  private eventName = 'message';
  private dataLines: string[] = [];

  /** Feed a chunk; returns complete events produced by this chunk. */
  push(chunk: string): SseEvent[] {
    const events: SseEvent[] = [];
    this.buffer += chunk;
    for (;;) {
      const idx = this.buffer.indexOf('\n');
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (line === '') {
        if (this.dataLines.length > 0) {
          events.push({ event: this.eventName, data: this.dataLines.join('\n') });
        }
        this.eventName = 'message';
        this.dataLines = [];
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') this.eventName = value;
      else if (field === 'data') this.dataLines.push(value);
      // `id`/`retry` fields ignored (no reconnection semantics here)
    }
    return events;
  }

  /** Flush any trailing buffered event (when the stream ends mid-event/line). */
  end(): SseEvent[] {
    // The buffer may hold a final line without a terminating newline.
    if (this.buffer.length > 0) {
      const line = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') this.eventName = value;
        else if (field === 'data') this.dataLines.push(value);
      }
    }
    if (this.dataLines.length === 0) return [];
    const e: SseEvent = { event: this.eventName, data: this.dataLines.join('\n') };
    this.eventName = 'message';
    this.dataLines = [];
    return [e];
  }
}

/** Parse a complete SSE text into events (tests + non-streaming fallbacks). */
export function parseSse(text: string): SseEvent[] {
  const parser = new SseParser();
  const events = parser.push(text);
  events.push(...parser.end());
  return events;
}

/** Iterate `data:` JSON payloads of a streaming response body. */
export async function* iterateSseData(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<{ event: string; data: string }> {
  const parser = new SseParser();
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      for (const ev of parser.push(text)) yield ev;
    }
    for (const ev of parser.end()) yield ev;
  } finally {
    reader.releaseLock();
  }
}
