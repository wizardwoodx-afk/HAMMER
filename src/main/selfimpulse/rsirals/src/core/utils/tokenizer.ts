/**
 * Heuristic tokenizer + truncation utilities (density-aware; the plain ~4-chars-per-token heuristic lives in text.ts). RSIRALS never ships a real BPE
 * vocab in core; these estimators (chars-per-token calibration) are used for
 * budget accounting where ±10% accuracy is acceptable, and for safe truncation
 * of prompts to a token ceiling.
 */

/** Average characters per token for English prose (OpenAI-calibrated ≈4). */
export const CHARS_PER_TOKEN_DEFAULT = 4;

/** Tokenizer presets per content class. */
export const TOKEN_DENSITY = {
  prose: 4,
  code: 3.2,
  json: 2.8,
  log: 3.5,
} as const;

export type TokenDensity = keyof typeof TOKEN_DENSITY;

/** Estimate token count for a string. */
export function estimateTokensEx(text: string, density: TokenDensity | number = 'prose'): number {
  const c = typeof density === 'number' ? density : TOKEN_DENSITY[density];
  if (text.length === 0) return 0;
  // whitespace runs and punctuation shift the ratio slightly; coarse correction
  const words = text.split(/\s+/).filter(Boolean).length;
  const charEstimate = text.length / c;
  return Math.max(1, Math.round((charEstimate + words * 0.75) / 2 + charEstimate / 2));
}

/** Truncate a string to at most `maxTokens` estimated tokens. */
export function truncateToTokens(text: string, maxTokens: number, density: TokenDensity | number = 'prose'): string {
  if (estimateTokensEx(text, density) <= maxTokens) return text;
  const c = typeof density === 'number' ? density : TOKEN_DENSITY[density];
  const charBudget = Math.max(0, Math.floor(maxTokens * c));
  return text.slice(0, charBudget);
}

/** Truncate keeping the head and tail of the string with an elision marker. */
export function truncateMiddle(text: string, maxTokens: number, marker = '…[truncated]…', density: TokenDensity | number = 'prose'): string {
  if (estimateTokensEx(text, density) <= maxTokens) return text;
  const c = typeof density === 'number' ? density : TOKEN_DENSITY[density];
  const budget = Math.max(marker.length + 8, Math.floor(maxTokens * c) - marker.length);
  const head = Math.ceil(budget / 2);
  const tail = budget - head;
  return text.slice(0, head) + marker + (tail > 0 ? text.slice(-tail) : '');
}

/**
 * Split text into token-budgeted chunks on paragraph/sentence boundaries
 * where possible (hard character split as fallback). Returns chunks with
 * their estimated token counts and original char ranges.
 */
export function chunkByTokens(
  text: string,
  maxTokensPerChunk: number,
  density: TokenDensity | number = 'prose',
): Array<{ text: string; tokens: number; start: number; end: number }> {
  const c = typeof density === 'number' ? density : TOKEN_DENSITY[density];
  const maxChars = Math.max(64, Math.floor(maxTokensPerChunk * c));
  const chunks: Array<{ text: string; tokens: number; start: number; end: number }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + maxChars);
    if (end < text.length) {
      // prefer paragraph break, then sentence end, then whitespace
      const window = text.slice(cursor, end);
      const para = window.lastIndexOf('\n\n');
      const sent = Math.max(window.lastIndexOf('. '), window.lastIndexOf('\n'));
      const ws = window.lastIndexOf(' ');
      const cut = para > maxChars * 0.3 ? para + 2 : sent > maxChars * 0.3 ? sent + 1 : ws > maxChars * 0.3 ? ws + 1 : end - cursor;
      end = cursor + cut;
    }
    const slice = text.slice(cursor, end);
    chunks.push({ text: slice, tokens: estimateTokensEx(slice, density), start: cursor, end });
    cursor = end;
  }
  return chunks;
}

/** Estimate tokens for a JSON-serializable value (canonical JSON form). */
export function estimateTokensForValue(value: unknown, density: TokenDensity | number = 'json'): number {
  return estimateTokensEx(JSON.stringify(value), density);
}
