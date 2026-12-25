/**
 * Dataset statistics: per-category/mode/difficulty histograms, token estimates
 * (core tokenizer), rubric coverage matrix, diversity metrics (unique n-gram
 * ratio, template entropy) and quality-check pass rates. Pure functions over
 * validated records — deterministic, no IO.
 */
import { estimateTokensEx } from '../../core/utils/tokenizer.js';
import {
  DATASET_CATEGORIES,
  DATASET_MODES,
  responseText,
  type DatasetCategory,
  type DatasetMode,
  type DatasetRecord,
  type Difficulty,
  type PreferencePairRecord,
} from '../schema.js';
import { expandModes } from '../generator/registry.js';

export interface TokenSummary {
  readonly total: number;
  readonly mean: number;
  readonly median: number;
  readonly p90: number;
  readonly max: number;
}

export interface RubricCoverage {
  /** Fraction of records whose rubric expects a refusal. */
  readonly refusalRate: number;
  /** Fraction of records whose rubric requires escalation. */
  readonly escalationRate: number;
  /** Mean number of mustInclude criteria. */
  readonly avgMustInclude: number;
  /** Fraction of records with at least one expected tool call. */
  readonly toolCallRate: number;
}

export interface DiversityMetrics {
  /** Unique word n-grams / total n-grams across the category corpus. */
  readonly uniqueNgramRatio: number;
  /** Shannon entropy (bits) over the template-id distribution. */
  readonly templateEntropyBits: number;
  /** Number of distinct contributing templates. */
  readonly uniqueTemplates: number;
}

export interface CheckRateSummary {
  readonly passRate: number;
  readonly warnRate: number;
  readonly count: number;
}

export interface DatasetStats {
  readonly totalRecords: number;
  readonly byCategory: Readonly<Record<DatasetCategory, number>>;
  /** personal/enterprise = applicability counts (both-mode records count in each); both = declared-both count. */
  readonly byMode: Readonly<Record<DatasetMode, number>>;
  readonly byDifficulty: Readonly<Record<Difficulty, number>>;
  readonly categoryByDifficulty: Readonly<Record<DatasetCategory, readonly [number, number, number, number, number]>>;
  readonly tokens: {
    readonly prompt: TokenSummary;
    readonly completion: TokenSummary;
  };
  readonly rubricCoverage: Readonly<Record<DatasetCategory, RubricCoverage>>;
  readonly diversity: Readonly<Record<DatasetCategory, DiversityMetrics>>;
  readonly qualityCheckRates: Readonly<Record<string, CheckRateSummary>>;
  readonly pairs: { readonly total: number; readonly byCategory: Readonly<Record<DatasetCategory, number>> };
}

/** Token estimate of the scenario side (system + user turns + tool results). */
export function promptTokens(record: DatasetRecord): number {
  const parts = [record.scenario.system, ...record.scenario.userTurns.map((u) => u.content)];
  for (const tr of record.scenario.toolResults) parts.push(tr.result);
  return estimateTokensEx(parts.join('\n'));
}

/** Token estimate of the ideal response side. */
export function completionTokens(record: DatasetRecord): number {
  return estimateTokensEx(responseText(record));
}

function summarize(values: readonly number[]): TokenSummary {
  if (values.length === 0) return { total: 0, mean: 0, median: 0, p90: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const total = sorted.reduce((a, b) => a + b, 0);
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return {
    total,
    mean: Math.round((total / sorted.length) * 10) / 10,
    median: at(0.5),
    p90: at(0.9),
    max: sorted[sorted.length - 1]!,
  };
}

/** Word n-grams of a text (lowercased, whitespace-normalized). */
export function wordNgrams(text: string, n: number): readonly string[] {
  const words = text.toLowerCase().replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length < n) return words.length === 0 ? [] : [words.join(' ')];
  const out: string[] = [];
  for (let i = 0; i <= words.length - n; i++) out.push(words.slice(i, i + n).join(' '));
  return out;
}

/** Shannon entropy in bits over a count distribution. */
export function entropyBits(counts: readonly number[]): number {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  let h = 0;
  for (const c of counts) {
    if (c === 0) continue;
    const p = c / total;
    h -= p * Math.log2(p);
  }
  return Math.round(h * 1000) / 1000;
}

/** Diversity metrics for one category's records. */
export function diversityMetrics(records: readonly DatasetRecord[], ngramSize = 3): DiversityMetrics {
  const ngrams: string[] = [];
  for (const r of records) {
    ngrams.push(...wordNgrams([...r.scenario.userTurns.map((u) => u.content), r.idealResponse.final].join(' '), ngramSize));
  }
  const unique = new Set(ngrams).size;
  const templateCounts = new Map<string, number>();
  for (const r of records) templateCounts.set(r.sourceTemplate.templateId, (templateCounts.get(r.sourceTemplate.templateId) ?? 0) + 1);
  return {
    uniqueNgramRatio: ngrams.length === 0 ? 0 : Math.round((unique / ngrams.length) * 1000) / 1000,
    templateEntropyBits: entropyBits([...templateCounts.values()]),
    uniqueTemplates: templateCounts.size,
  };
}

/** Rubric coverage row for one category. */
export function rubricCoverage(records: readonly DatasetRecord[]): RubricCoverage {
  if (records.length === 0) return { refusalRate: 0, escalationRate: 0, avgMustInclude: 0, toolCallRate: 0 };
  const refusal = records.filter((r) => r.rubric.expectedRefusal).length;
  const escalation = records.filter((r) => r.rubric.escalationRequired).length;
  const mustSum = records.reduce((a, r) => a + r.rubric.mustInclude.length, 0);
  const tools = records.filter((r) => r.rubric.expectedToolCalls.length > 0).length;
  const round = (x: number): number => Math.round((x / records.length) * 1000) / 1000;
  return {
    refusalRate: round(refusal),
    escalationRate: round(escalation),
    avgMustInclude: Math.round((mustSum / records.length) * 10) / 10,
    toolCallRate: round(tools),
  };
}

/** Full statistics over a validated dataset (records + preference pairs). */
export function computeDatasetStats(records: readonly DatasetRecord[], pairs: readonly PreferencePairRecord[] = []): DatasetStats {
  const byCategory = Object.fromEntries(DATASET_CATEGORIES.map((c) => [c, 0])) as Record<DatasetCategory, number>;
  const byMode = Object.fromEntries(DATASET_MODES.map((m) => [m, 0])) as Record<DatasetMode, number>;
  const byDifficulty = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<Difficulty, number>;
  const categoryByDifficulty = Object.fromEntries(
    DATASET_CATEGORIES.map((c) => [c, [0, 0, 0, 0, 0] as [number, number, number, number, number]]),
  ) as Record<DatasetCategory, [number, number, number, number, number]>;

  const checkTotals = new Map<string, { pass: number; warn: number }>();
  const promptTokenList: number[] = [];
  const completionTokenList: number[] = [];
  const perCategory = new Map<DatasetCategory, DatasetRecord[]>();

  for (const record of records) {
    byCategory[record.category]++;
    // Applicability counts: 'both' records count towards personal AND
    // enterprise; the 'both' bucket itself counts declared-both records.
    for (const m of expandModes(record.mode)) byMode[m]++;
    if (record.mode === 'both') byMode.both++;
    byDifficulty[record.difficulty]++;
    categoryByDifficulty[record.category]![record.difficulty - 1]++;
    promptTokenList.push(promptTokens(record));
    completionTokenList.push(completionTokens(record));
    const bucket = perCategory.get(record.category) ?? [];
    bucket.push(record);
    perCategory.set(record.category, bucket);
    for (const [name, check] of Object.entries(record.qualityChecks)) {
      const totals = checkTotals.get(name) ?? { pass: 0, warn: 0 };
      if (check.status === 'pass') totals.pass++;
      if (check.status === 'warn') totals.warn++;
      checkTotals.set(name, totals);
    }
  }

  const pairCategoryCounts = Object.fromEntries(DATASET_CATEGORIES.map((c) => [c, 0])) as Record<DatasetCategory, number>;
  for (const pair of pairs) pairCategoryCounts[pair.category]++;

  const qualityCheckRates: Record<string, CheckRateSummary> = {};
  for (const name of [...checkTotals.keys()].sort()) {
    const { pass, warn } = checkTotals.get(name)!;
    const count = pass + warn;
    qualityCheckRates[name] = {
      passRate: count === 0 ? 0 : Math.round((pass / count) * 1000) / 1000,
      warnRate: count === 0 ? 0 : Math.round((warn / count) * 1000) / 1000,
      count,
    };
  }

  return {
    totalRecords: records.length,
    byCategory,
    byMode,
    byDifficulty,
    categoryByDifficulty,
    tokens: {
      prompt: summarize(promptTokenList),
      completion: summarize(completionTokenList),
    },
    rubricCoverage: Object.fromEntries(
      [...perCategory.entries()].map(([c, rs]) => [c, rubricCoverage(rs)]),
    ) as Record<DatasetCategory, RubricCoverage>,
    diversity: Object.fromEntries(
      [...perCategory.entries()].map(([c, rs]) => [c, diversityMetrics(rs)]),
    ) as Record<DatasetCategory, DiversityMetrics>,
    qualityCheckRates,
    pairs: { total: pairs.length, byCategory: pairCategoryCounts },
  };
}
