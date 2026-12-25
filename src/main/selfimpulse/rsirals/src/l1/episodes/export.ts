/**
 * Episode export: converts stored EpisodeRecords into SFT/DPO-ready JSONL
 * training rows for the L2 trainer and L3 distillation pipelines. Applies
 * quality gates (min steps, known outcome, dedupe by task) so exports are
 * curation-ready. Pure transformation + bounded store reads.
 */
import type { EpisodeRecord } from '../schemas/episode.js';
import type { EpisodeStore } from './store.js';
import { contentDigest, nowIso } from '../utils.js';

/** A single supervised row: prompt → target completion with metadata. */
export interface SftRow {
  episodeId: string;
  taskType: string;
  /** Serialized prompt (task input + transcript head). */
  prompt: string;
  /** Target output (final answer). */
  completion: string;
  outcome: string;
  reward?: number;
  /** Tool names applied in order (for tool-trace conditioning). */
  toolsUsed: string[];
  /** Content digest of the prompt for export-level dedupe. */
  promptDigest: string;
}

export interface ExportOptions {
  /** Episode kinds to include (default: all known outcomes). */
  outcomes?: Array<'success' | 'failure' | 'partial'>;
  /** Minimum step count for an episode to be exported. */
  minSteps?: number;
  /** Only include episodes whose final answer is non-empty. */
  requireAnswer?: boolean;
  /** Dedupe rows by prompt digest. */
  dedupePrompts?: boolean;
  /** Max rows exported. */
  maxRows?: number;
  /** Chars of transcript head prepended to the prompt (0 = prompt only). */
  transcriptHeadChars?: number;
}

export const DEFAULT_EXPORT_OPTIONS: Required<ExportOptions> = {
  outcomes: ['success', 'failure', 'partial'],
  minSteps: 2,
  requireAnswer: true,
  dedupePrompts: true,
  maxRows: 10_000,
  transcriptHeadChars: 1200,
};

export interface ExportResult {
  rows: SftRow[];
  considered: number;
  dropped: number;
  exportedAt: string;
  /** JSONL serialization of the rows (one JSON object per line). */
  jsonl: string;
}

/** Render a compact transcript head for prompt conditioning. */
export function transcriptHeadOf(episode: EpisodeRecord, maxChars: number): string {
  if (maxChars <= 0) return '';
  const lines: string[] = [];
  for (const s of episode.steps) {
    const kind = s.kind.toUpperCase();
    const tool = s.toolName ? `(${s.toolName}) ` : '';
    const verdict = s.verdict === 'error' ? ' [ERROR]' : '';
    lines.push(`#${s.index} ${kind} ${tool}${s.content.slice(0, 200)}${verdict}`);
    const text = lines.join('\n');
    if (text.length >= maxChars) return text.slice(0, maxChars);
  }
  return lines.join('\n').slice(0, maxChars);
}

/** Convert one episode to an SFT row; null when it fails the gates. */
export function episodeToSftRow(episode: EpisodeRecord, opts: Required<ExportOptions>): SftRow | null {
  if (!opts.outcomes.includes(episode.outcome)) return null;
  if (episode.steps.length < opts.minSteps) return null;
  const answerStep = [...episode.steps].reverse().find((s) => s.kind === 'answer');
  const completion = (episode.taskOutput || answerStep?.content || '').trim();
  if (opts.requireAnswer && completion.length === 0) return null;
  const toolsUsed = episode.steps
    .filter((s) => s.kind === 'tool_call' && s.toolName)
    .map((s) => s.toolName!);
  const prompt = [
    `TASK (${episode.taskType}): ${episode.taskInput}`,
    opts.transcriptHeadChars > 0 ? transcriptHeadOf(episode, opts.transcriptHeadChars) : '',
  ]
    .filter(Boolean)
    .join('\n');
  return {
    episodeId: episode.id,
    taskType: episode.taskType,
    prompt,
    completion,
    outcome: episode.outcome,
    reward: episode.reward,
    toolsUsed,
    promptDigest: contentDigest(prompt),
  };
}

/**
 * Export episodes from a store into SFT rows + JSONL. Bounded by maxRows and
 * the AbortSignal; deterministic ordering (recency via the store's sort).
 */
export async function exportSftRows(
  store: EpisodeStore,
  options: ExportOptions = {},
  signal?: AbortSignal,
): Promise<ExportResult> {
  const opts = { ...DEFAULT_EXPORT_OPTIONS, ...options };
  const episodes = await store.list({ sortBy: 'recency' }, signal);
  const rows: SftRow[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const ep of episodes) {
    signal?.throwIfAborted();
    if (rows.length >= opts.maxRows) break;
    const row = episodeToSftRow(ep, opts);
    if (!row) {
      dropped++;
      continue;
    }
    if (opts.dedupePrompts && seen.has(row.promptDigest)) {
      dropped++;
      continue;
    }
    seen.add(row.promptDigest);
    rows.push(row);
  }
  return {
    rows,
    considered: episodes.length,
    dropped,
    exportedAt: nowIso(),
    jsonl: rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length > 0 ? '\n' : ''),
  };
}

/** Build DPO-style preference pairs from success/failure episodes sharing a task type. */
export function buildDpoPairs(
  rows: SftRow[],
  maxPairs = 100,
): Array<{ promptDigest: string; chosen: SftRow; rejected: SftRow; margin: number }> {
  const byTask = new Map<string, { success: SftRow[]; failure: SftRow[] }>();
  for (const r of rows) {
    const bucket = byTask.get(r.taskType) ?? { success: [], failure: [] };
    (r.outcome === 'success' ? bucket.success : bucket.failure).push(r);
    byTask.set(r.taskType, bucket);
  }
  const pairs: Array<{ promptDigest: string; chosen: SftRow; rejected: SftRow; margin: number }> = [];
  for (const [, bucket] of byTask) {
    for (const chosen of bucket.success) {
      if (pairs.length >= maxPairs) return pairs;
      const rejected = bucket.failure.find(
        (f) => jaccardish(chosen.prompt, f.prompt) > 0.5,
      );
      if (!rejected) continue;
      pairs.push({
        promptDigest: chosen.promptDigest,
        chosen,
        rejected,
        margin: (chosen.reward ?? 1) - (rejected.reward ?? 0),
      });
    }
  }
  return pairs;
}

/** Cheap prompt similarity via shared 4-gram word shingles. */
function jaccardish(a: string, b: string): number {
  const shingles = (t: string) => {
    const words = t.toLowerCase().split(/\W+/).filter(Boolean);
    const set = new Set<string>();
    for (let i = 0; i + 3 < words.length; i++) set.add(words.slice(i, i + 4).join(' '));
    return set;
  };
  const sa = shingles(a);
  const sb = shingles(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const s of sa) if (sb.has(s)) inter++;
  return inter / (sa.size + sb.size - inter);
}
