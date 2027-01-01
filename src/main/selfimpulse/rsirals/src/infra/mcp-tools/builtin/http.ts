/**
 * Built-in HTTP fetch tool guarded by a domain allowlist network guard
 * (mirrors safety/sandbox/network-guard semantics): only https, allowlisted
 * hosts, response size + content-type caps, no redirects crossing policy.
 */
import { z } from 'zod';
import { defineTool, type Tool } from '../tool.js';

export interface HttpFetchToolOptions {
  /** Allowed hosts (exact host or wildcard suffix like '.example.com'). */
  allowedHosts: string[];
  /** Max response bytes retained. */
  maxBytes?: number;
  /** Timeout ms. */
  timeoutMs?: number;
  /** Custom fetch for tests. */
  fetchFn?: typeof fetch;
  /** Allowed response content-type prefixes (default text/* + application/json). */
  allowedContentTypes?: string[];
  /** Max redirects followed (each hop is re-validated). Default 5. */
  maxRedirects?: number;
}

function hostAllowed(allowedHosts: string[], host: string): boolean {
  const h = host.toLowerCase();
  return allowedHosts.some((raw) => {
    const pattern = raw.toLowerCase().trim();
    if (pattern.startsWith('*.')) {
      return h.endsWith(pattern.slice(1)) || h === pattern.slice(2);
    }
    return h === pattern;
  });
}

/** Protocol + host allowlist check shared by the initial URL and redirects. */
function checkUrl(url: URL, allowedHosts: string[]): string | null {
  if (url.protocol !== 'https:') return `protocol '${url.protocol}' denied; https only`;
  if (!hostAllowed(allowedHosts, url.hostname)) return `host '${url.hostname}' not in allowlist`;
  return null;
}

/** Read at most `maxBytes` of a response body, cancelling the rest. */
async function readBounded(res: Response, maxBytes: number): Promise<{ bytes: Uint8Array; total: number; truncated: boolean }> {
  const body = res.body as ReadableStream<Uint8Array> | null;
  if (!body || typeof body.getReader !== 'function') {
    const buf = new Uint8Array(await res.arrayBuffer());
    return { bytes: buf.slice(0, maxBytes), total: buf.byteLength, truncated: buf.byteLength > maxBytes };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (kept < maxBytes) {
        const room = maxBytes - kept;
        const slice = value.byteLength > room ? value.subarray(0, room) : value;
        chunks.push(slice);
        kept += slice.byteLength;
      }
      // Keep draining only until the cap is hit; then cancel the transfer.
      if (kept >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock?.();
  }
  const bytes = new Uint8Array(kept);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return { bytes, total: Math.max(total, kept), truncated: total > kept };
}

/** HTTP fetch tool: http.fetch. */
export function httpFetchTool(opts: HttpFetchToolOptions): Tool {
  const maxBytes = opts.maxBytes ?? 512 * 1024;
  const types = opts.allowedContentTypes ?? ['text/', 'application/json'];
  const maxRedirects = opts.maxRedirects ?? 5;
  return defineTool({
    name: 'http.fetch',
    description: 'Fetch a URL (GET) from the allowlisted hosts and return the body as text.',
    input: z.object({ url: z.string().url() }),
    risk: 'medium',
    mutating: false,
    run: async (args, _ctx, signal) => {
      void _ctx;
      const a = args as { url: string };
      let parsed: URL;
      try {
        parsed = new URL(a.url);
      } catch {
        return { text: 'invalid URL', isError: true, errorKind: 'validation' };
      }
      const initialProblem = checkUrl(parsed, opts.allowedHosts);
      if (initialProblem) return { text: initialProblem, isError: true, errorKind: 'denied' };
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), opts.timeoutMs ?? 30_000);
      try {
        const doFetch = opts.fetchFn ?? fetch;
        let target = parsed;
        let res: Response;
        let hops = 0;
        for (;;) {
          // Redirects are followed manually so EVERY hop is re-validated
          // against the same https + host allowlist; automatic following
          // would let an allowlisted host bounce the request anywhere.
          res = await doFetch(target.toString(), { method: 'GET', redirect: 'manual', signal: ctrl.signal });
          const location = res.headers.get('location');
          const isRedirect = res.status >= 300 && res.status < 400 && location !== null;
          if (!isRedirect) break;
          hops++;
          if (hops > maxRedirects) {
            return { text: `too many redirects (> ${maxRedirects})`, isError: true, errorKind: 'execution' };
          }
          let next: URL;
          try {
            next = new URL(location, target);
          } catch {
            return { text: `redirect to invalid location '${location}'`, isError: true, errorKind: 'execution' };
          }
          const problem = checkUrl(next, opts.allowedHosts);
          if (problem) {
            return { text: `redirect to '${next}' denied: ${problem}`, isError: true, errorKind: 'denied' };
          }
          target = next;
        }
        const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
        if (!types.some((t) => contentType.startsWith(t))) {
          return { text: `content-type '${contentType}' not permitted`, isError: true, errorKind: 'denied' };
        }
        if (!res.ok) {
          return { text: `HTTP ${res.status} ${res.statusText}`, isError: true, errorKind: 'execution', data: { status: res.status } };
        }
        // Bounded read: a hostile/huge body must never be fully buffered.
        const body = await readBounded(res, maxBytes);
        const text = new TextDecoder().decode(body.bytes);
        return {
          text: body.truncated ? `${text}\n…[truncated at ${maxBytes} bytes]` : text,
          data: { status: res.status, contentType, bytes: body.total, truncated: body.truncated },
        };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { text: `fetch failed: ${message}`, isError: true, errorKind: 'execution' };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    },
  });
}
