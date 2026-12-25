/**
 * Citations and answer-context assembly. Turns scored retrieval hits into a
 * numbered context block and verifies the [n] markers returned by a
 * synthesizer against the chunks that were actually retrieved.
 */

import type { RetrievalHit } from './retrieval';

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** One numbered citation pointing at the chunk that backs it. */
export interface CitationRef {
  readonly n: number;
  readonly documentId: string;
  readonly documentTitle: string;
  readonly chunkId: string;
  readonly seq: number;
  readonly score: number;
}

/** The assembled context block plus its citation registry. */
export interface ContextBlock {
  readonly context: string;
  readonly citations: readonly CitationRef[];
}

export interface ContextOptions {
  readonly maxChars?: number;
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

/** Per-chunk render cap: keeps one source from flooding the context block. */
export const CHUNK_RENDER_CAP = 1_200;

/** Total context budget for the knowledge block. */
export const CONTEXT_MAX_CHARS = 12_000;

/** Marker the synthesizer is instructed to use: [1], [2], ... */
const CITATION_MARKER = /\[(\d{1,3})\]/g;

// ---------------------------------------------------------------------------
// Context assembly
// ---------------------------------------------------------------------------

/** Cap a chunk render, marking truncation with an ellipsis. */
function capChunk(content: string, max: number): string {
  if (content.length <= max) return content;
  return `${content.slice(0, Math.max(1, max - 1))}\u2026`;
}

/**
 * Build the numbered context block. Chunks are rendered in hit order; when
 * the budget is exceeded the lowest-scored tail is dropped entirely rather
 * than cut mid-sentence. The top hit is always included, truncated to fit.
 */
export function assembleContextBlock(
  hits: readonly RetrievalHit[],
  opts: ContextOptions = {},
): ContextBlock {
  const maxChars = Math.max(CHUNK_RENDER_CAP, opts.maxChars ?? CONTEXT_MAX_CHARS);
  const citations: CitationRef[] = [];
  const parts: string[] = [];
  let used = 0;

  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    const n = i + 1;
    const header = `[${n}] ${hit.documentTitle} (chunk ${hit.seq}):\n`;
    const body = capChunk(hit.content, CHUNK_RENDER_CAP);
    const render = `${header}${body}`;
    const cost = render.length + (parts.length > 0 ? 1 : 0);

    if (used + cost > maxChars) {
      if (i === 0) {
        const room = Math.max(1, maxChars - header.length);
        parts.push(`${header}${capChunk(hit.content, room)}`);
        citations.push({
          n,
          documentId: hit.documentId,
          documentTitle: hit.documentTitle,
          chunkId: hit.chunkId,
          seq: hit.seq,
          score: hit.score,
        });
      }
      break;
    }

    parts.push(render);
    used += cost;
    citations.push({
      n,
      documentId: hit.documentId,
      documentTitle: hit.documentTitle,
      chunkId: hit.chunkId,
      seq: hit.seq,
      score: hit.score,
    });
  }

  return { context: parts.join('\n\n'), citations };
}

// ---------------------------------------------------------------------------
// Citation binding
// ---------------------------------------------------------------------------

export interface BindResult {
  readonly answer: string;
  /** Number of [n] markers that had no backing citation and were removed. */
  readonly unresolved: number;
}

/** Keep markers backed by a citation and strip the rest. */
export function bindCitations(answer: string, citations: readonly CitationRef[]): BindResult {
  if (citations.length === 0) {
    const stripped = answer.replace(CITATION_MARKER, '');
    const unresolved = countMarkers(answer);
    return { answer: tidy(stripped), unresolved };
  }

  let unresolved = 0;
  const resolved = answer.replace(CITATION_MARKER, (full, digits: string) => {
    const n = Number.parseInt(digits, 10);
    if (Number.isInteger(n) && n >= 1 && n <= citations.length) return full;
    unresolved += 1;
    return '';
  });
  return { answer: tidy(resolved), unresolved };
}

/** Count citation markers without modifying the text. */
function countMarkers(text: string): number {
  let count = 0;
  for (const _match of text.matchAll(CITATION_MARKER)) count += 1;
  return count;
}

/** Collapse space runs left behind by marker removal, preserving newlines. */
function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' '))
    .join('\n');
}

// ---------------------------------------------------------------------------
// Footer rendering
// ---------------------------------------------------------------------------

/** Render the human-facing sources footer. */
export function renderCitations(citations: readonly CitationRef[]): string {
  if (citations.length === 0) {
    return 'Sources: none (no knowledge chunks backed this answer)';
  }
  const lines = citations.map(
    (citation) =>
      `[${citation.n}] ${citation.documentTitle} \u00b7 chunk ${citation.seq} (score ${citation.score.toFixed(2)})`,
  );
  return `Sources:\n${lines.join('\n')}`;
}

// ---------------------------------------------------------------------------
// Compact citation payloads
// ---------------------------------------------------------------------------

/** Minimal wire form of a citation for logs and JSON payloads. */
export interface CitationSummary {
  readonly chunkId: string;
  readonly documentId: string;
  readonly seq: number;
  readonly score: number;
}

/** Compact the hits into a stable, JSON-safe summary list. */
export function summarizeCitations(hits: readonly RetrievalHit[]): CitationSummary[] {
  return hits.map((hit) => ({
    chunkId: hit.chunkId,
    documentId: hit.documentId,
    seq: hit.seq,
    score: Number(hit.score.toFixed(4)),
  }));
}
