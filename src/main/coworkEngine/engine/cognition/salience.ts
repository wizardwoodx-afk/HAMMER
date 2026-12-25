// Static importance scoring for memory nodes.
//
// Salience measures how much content deserves to be remembered, independent
// of any query. Five signals are blended using a frozen weight table and
// every result ships a per-signal breakdown so callers can explain the score.

import { tokenizeForEmbedding } from './embed';
import {
  SALIENCE_SIGNAL_NAMES,
  clamp01,
  roundTo,
  type IdfLookup,
  type SalienceSignalName,
  type SalienceWeights,
} from './types';

/** Canonical salience weights. */
export const SALIENCE_WEIGHT_TABLE: Readonly<SalienceWeights> = Object.freeze({
  novelty: 0.18,
  emotion: 0.16,
  recency: 0.22,
  entity: 0.12,
  goal: 0.32,
});

/** Validate weights, drop invalid entries and renormalize to one. */
export function normalizeSalienceWeights(weights: Partial<SalienceWeights>): SalienceWeights {
  const raw: Record<SalienceSignalName, number> = {
    novelty: weights.novelty ?? SALIENCE_WEIGHT_TABLE.novelty,
    emotion: weights.emotion ?? SALIENCE_WEIGHT_TABLE.emotion,
    recency: weights.recency ?? SALIENCE_WEIGHT_TABLE.recency,
    entity: weights.entity ?? SALIENCE_WEIGHT_TABLE.entity,
    goal: weights.goal ?? SALIENCE_WEIGHT_TABLE.goal,
  };
  let sum = 0;
  for (const name of SALIENCE_SIGNAL_NAMES) {
    const value = raw[name];
    if (!Number.isFinite(value) || value < 0) raw[name] = 0;
    else sum += value;
  }
  if (sum <= 0) return { ...SALIENCE_WEIGHT_TABLE };
  const out = { ...raw };
  for (const name of SALIENCE_SIGNAL_NAMES) out[name] = roundTo(raw[name] / sum, 6);
  return out;
}

/** Severity, urgency and general emphasis markers. */
const MARKER_TIERS: ReadonlyArray<{ readonly weight: number; readonly words: readonly string[] }> =
  Object.freeze([
    {
      weight: 0.34,
      words: Object.freeze([
        'critical', 'fatal', 'outage', 'breach', 'exploit', 'vulnerability',
        'emergency', 'severe', 'corruption', 'irreversible', 'unrecoverable',
      ]),
    },
    {
      weight: 0.2,
      words: Object.freeze([
        'urgent', 'immediately', 'asap', 'blocked', 'blocker', 'failing',
        'failure', 'failed', 'broken', 'crash', 'error', 'exception',
        'deadline', 'overdue', 'escalate', 'rollback', 'hotfix', 'incident',
        'warning', 'regression', 'timeout',
      ]),
    },
    {
      weight: 0.11,
      words: Object.freeze([
        'important', 'must', 'required', 'careful', 'dangerous', 'risky',
        'unexpected', 'surprised', 'terrible', 'worst', 'best', 'painful',
      ]),
    },
  ]);

/** Emotional and emphasis intensity in [0, 1]. */
export function emotionalIntensity(text: string): number {
  if (text.length === 0) return 0;
  const lower = text.toLowerCase();
  const tokenCount = Math.max(1, tokenizeForEmbedding(text).length);
  let weighted = 0;
  for (const { weight, words } of MARKER_TIERS) {
    let hits = 0;
    for (const marker of words) {
      const pattern = new RegExp(
        `(?:^|[^a-z0-9_])${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^a-z0-9_]|$)`,
        'g',
      );
      hits += lower.match(pattern)?.length ?? 0;
    }
    weighted += weight * hits;
  }
  const exclamations = Math.min(3, text.match(/!/g)?.length ?? 0);
  const shouting = Math.min(2, text.match(/\b[A-Z]{3,}\b/g)?.length ?? 0);
  return 1 - Math.exp(-((weighted * 4) / tokenCount + 0.06 * exclamations + 0.1 * shouting));
}

/** One entity-like span with its extractor name. */
export interface EntitySpan {
  readonly value: string;
  readonly kind: 'path' | 'url' | 'email' | 'identifier' | 'version' | 'number' | 'proper_noun' | 'quoted';
}

const ENTITY_PATTERNS: ReadonlyArray<{ readonly kind: EntitySpan['kind']; readonly re: RegExp }> =
  Object.freeze([
    { kind: 'url', re: /\bhttps?:\/\/[^\s"'<>)]+/g },
    { kind: 'email', re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g },
    { kind: 'path', re: /(?:^|[\s("'`])((?:\/|~\/|\.{1,2}\/)[\w.\-/]+)/g },
    { kind: 'version', re: /\bv?\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?\b/g },
    { kind: 'identifier', re: /\b[a-z]+(?:_[a-z0-9]+){2,}\b|\b[A-Za-z][a-z]+(?:[A-Z][a-z0-9]+){2,}\b/g },
    { kind: 'quoted', re: /["'`]([^"'`\s]{2,64})["'`]/g },
  ]);

/** Extract entity-like spans, deduplicated and in first-seen order. */
export function extractEntities(text: string): readonly EntitySpan[] {
  if (typeof text !== 'string' || text.length === 0) return Object.freeze([]);
  const seen = new Set<string>();
  const spans: EntitySpan[] = [];
  const push = (value: string, kind: EntitySpan['kind']): void => {
    const trimmed = value.trim();
    if (trimmed.length < 2 || trimmed.length > 128) return;
    const key = `${kind}:${trimmed.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    spans.push({ value: trimmed, kind });
  };
  for (const { kind, re } of ENTITY_PATTERNS) {
    for (const match of text.matchAll(re)) {
      const full = match[0];
      const grouped = match[1];
      if (typeof full === 'string') push(grouped !== undefined ? grouped : full, kind);
    }
  }
  for (const match of text.matchAll(/\b\d[\d,.]{1,15}\b/g)) {
    const value = match[0];
    if (typeof value === 'string') push(value, 'number');
  }
  return Object.freeze(spans);
}

/** Lowercase `kind:value` keys for entity overlap checks. */
export function extractEntityKeySet(text: string): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const span of extractEntities(text)) keys.add(`${span.kind}:${span.value.toLowerCase()}`);
  return keys;
}

/** Entity richness with a saturating density curve. */
export function entityRichness(text: string): number {
  const tokenCount = Math.max(1, tokenizeForEmbedding(text).length);
  const density = extractEntities(text).length / Math.max(3, tokenCount * 0.28);
  return clamp01(1 - Math.exp(-density));
}

/** Exponential recency factor. */
export function recencyFactor(at: number, now: number, halfLifeMs: number): number {
  const age = Math.max(0, now - at);
  if (halfLifeMs <= 0) return age === 0 ? 1 : 0;
  return Math.exp(-age / halfLifeMs);
}

function noveltyOf(tokens: readonly string[], idf: IdfLookup | null): number {
  if (tokens.length === 0) return 0;
  if (idf === null) return clamp01((new Set(tokens).size / tokens.length) * 0.75);
  const ceiling = Math.log(Math.max(2, idf.totalDocs()) + 1) + 1;
  let sum = 0;
  for (const token of tokens) {
    sum += Math.log((idf.totalDocs() + 1) / (idf.docFreq(token) + 1)) + 1;
  }
  return clamp01(sum / tokens.length / Math.max(0.001, ceiling));
}

/** Jaccard token overlap with goal text; neutral 0.5 when no goal is given. */
export function goalRelevance(text: string, goalText: string | null | undefined): number {
  if (goalText === null || goalText === undefined || goalText.trim().length === 0) return 0.5;
  const content = new Set(tokenizeForEmbedding(text));
  if (content.size === 0) return 0;
  const goal = new Set(tokenizeForEmbedding(goalText));
  if (goal.size === 0) return 0.5;
  let intersection = 0;
  for (const token of goal) if (content.has(token)) intersection++;
  const union = content.size + goal.size - intersection;
  return union === 0 ? 0 : clamp01(intersection / union);
}

/** One explainable contribution row. */
export interface SalienceSignalBreakdown {
  readonly signal: SalienceSignalName;
  readonly value: number;
  readonly weight: number;
  readonly contribution: number;
  readonly detail: string;
}

/** A blended salience score and its breakdown. */
export interface SalienceResult {
  readonly score: number;
  readonly breakdown: readonly SalienceSignalBreakdown[];
}

/** Inputs to the salience scorer. */
export interface SalienceInput {
  readonly text: string;
  readonly createdAt: number;
  readonly now: number;
  readonly goalText?: string;
  readonly idf?: IdfLookup | null;
  readonly weights?: Partial<SalienceWeights>;
  readonly recencyHalfLifeMs?: number;
}

/** Score one memory with a full per-signal breakdown. */
export function scoreSalience(input: SalienceInput): SalienceResult {
  const weights = normalizeSalienceWeights(input.weights ?? {});
  const halfLife = input.recencyHalfLifeMs ?? 6 * 60 * 60 * 1000;
  const now = Number.isFinite(input.now) ? input.now : input.createdAt;
  const tokens = tokenizeForEmbedding(input.text);
  const values: Record<SalienceSignalName, number> = {
    novelty: roundTo(noveltyOf(tokens, input.idf ?? null), 4),
    emotion: roundTo(emotionalIntensity(input.text), 4),
    recency: roundTo(recencyFactor(input.createdAt, now, halfLife), 4),
    entity: roundTo(entityRichness(input.text), 4),
    goal: roundTo(goalRelevance(input.text, input.goalText), 4),
  };
  const breakdown: SalienceSignalBreakdown[] = SALIENCE_SIGNAL_NAMES.map((signal) => ({
    signal,
    value: values[signal],
    weight: weights[signal],
    contribution: roundTo(values[signal] * weights[signal], 4),
    detail: `${signal} signal`,
  }));
  const score = roundTo(breakdown.reduce((acc, row) => acc + row.contribution, 0), 4);
  return { score: clamp01(score), breakdown: Object.freeze(breakdown) };
}

/** Compact explanation lines, strongest contribution first. */
export function explainSalience(result: SalienceResult): readonly string[] {
  return Object.freeze(
    [...result.breakdown]
      .sort((a, b) => b.contribution - a.contribution)
      .map((row) => `${row.signal}: ${row.value.toFixed(2)} x ${row.weight.toFixed(2)} = ${row.contribution.toFixed(2)}`),
  );
}
