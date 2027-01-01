// Header projection for safe request/response summaries.
//
// Sensitive header values never reach logs. Whitelisted names keep their
// values (truncated); everything else is counted but elided.

import type { JsonObject } from './types';

export const REDACTED_HEADERS: readonly string[] = Object.freeze([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
]);

export const LOGGED_HEADERS: readonly string[] = Object.freeze([
  'accept',
  'content-type',
  'if-none-match',
  'validator',
  'retry-after',
  'content-length',
]);

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/** Project header entries to a log-safe record. */
export function redactHeadersForLog(
  entries: Iterable<readonly [string, string]>,
): JsonObject {
  const out: JsonObject = {};
  let elided = 0;
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (REDACTED_HEADERS.includes(lower)) {
      out[lower] = '[redacted]';
      continue;
    }
    if (LOGGED_HEADERS.includes(lower)) {
      out[lower] = truncate(value, 160);
      continue;
    }
    elided += 1;
  }
  if (elided > 0) out['otherHeadersElided'] = elided;
  return out;
}
