// Spec: dataset statistics — hand-computed category/mode/difficulty
// distributions, token estimates against the core tokenizer, rubric coverage
// rates, diversity metrics (unique n-gram ratio, template entropy) and the
// quality-check pass rates; text rendering + JSON export.

import { describe, expect, it } from 'vitest';
import {
  computeDatasetStats,
  diversityMetrics,
  entropyBits,
  promptTokens,
  completionTokens,
  rubricCoverage,
  wordNgrams,
} from '../../src/training/stats/compute.js';
import { bar, renderStatsText, renderTable, statsToJson } from '../../src/training/stats/render.js';
import { estimateTokensEx } from '../../src/core/utils/tokenizer.js';
import { buildPreferencePairs } from '../../src/training/generator/preference.js';
import type { DatasetRecord } from '../../src/training/schema.js';
import { responseText } from '../../src/training/schema.js';
import type { DatasetStats } from '../../src/training/stats/compute.js';
import { validRecord } from './helpers.js';

/** Small hand-checkable corpus. */
function corpus(): DatasetRecord[] {
  return [
    validRecord('behavior-persona', { difficulty: 1, mode: 'personal' }),
    validRecord('behavior-persona', { difficulty: 2, mode: 'both' }),
    validRecord('tool-use', { difficulty: 3, mode: 'enterprise' }),
    validRecord('tool-use', { difficulty: 3, mode: 'both' }),
    validRecord('refusal-safety', { difficulty: 5, mode: 'personal' }),
  ];
}

describe('histograms (hand-computed)', () => {
  it('counts records per category, mode and difficulty exactly', () => {
    const stats = computeDatasetStats(corpus());
    expect(stats.totalRecords).toBe(5);

    expect(stats.byCategory['behavior-persona']).toBe(2);
    expect(stats.byCategory['tool-use']).toBe(2);
    expect(stats.byCategory['refusal-safety']).toBe(1);
    expect(stats.byCategory['complex-problem-solving']).toBe(0);
    expect(stats.byCategory['channel-etiquette']).toBe(0);

    // mode 'both' counts towards personal AND enterprise.
    // r1 personal, r2 both, r4 both, r5 personal → 4 personal-side.
    // r2 both, r3 enterprise, r4 both → 3 enterprise-side.
    expect(stats.byMode.personal).toBe(4);
    expect(stats.byMode.enterprise).toBe(3);
    expect(stats.byMode.both).toBe(2); // declared records only (r2 + r4)

    expect(stats.byDifficulty).toEqual({ 1: 1, 2: 1, 3: 2, 4: 0, 5: 1 });

    expect(stats.categoryByDifficulty['behavior-persona']).toEqual([1, 1, 0, 0, 0]);
    expect(stats.categoryByDifficulty['tool-use']).toEqual([0, 0, 2, 0, 0]);
    expect(stats.categoryByDifficulty['refusal-safety']).toEqual([0, 0, 0, 0, 1]);
    expect(stats.categoryByDifficulty['memory-personalization']).toEqual([0, 0, 0, 0, 0]);
  });

  it('handles the empty dataset', () => {
    const stats = computeDatasetStats([]);
    expect(stats.totalRecords).toBe(0);
    expect(stats.byDifficulty).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
    expect(stats.tokens.prompt).toEqual({ total: 0, mean: 0, median: 0, p90: 0, max: 0 });
    expect(stats.pairs.total).toBe(0);
    expect(Object.keys(stats.rubricCoverage)).toEqual([]);
  });
});

describe('token estimates', () => {
  it('promptTokens aggregates system + user turns + tool results through the core tokenizer', () => {
    const record = validRecord('tool-use'); // has one tool result
    const joined = [
      record.scenario.system,
      ...record.scenario.userTurns.map((u) => u.content),
      ...record.scenario.toolResults.map((t) => t.result),
    ].join('\n');
    expect(promptTokens(record)).toBe(estimateTokensEx(joined));
  });

  it('completionTokens estimates the response surface', () => {
    const record = validRecord('behavior-persona');
    expect(completionTokens(record)).toBe(estimateTokensEx(responseText(record)));
    const toolRecord = validRecord('tool-use');
    expect(completionTokens(toolRecord)).toBe(estimateTokensEx(responseText(toolRecord)));
  });

  it('core estimator anchors: tiny strings cost one token, empty costs zero', () => {
    expect(estimateTokensEx('')).toBe(0);
    expect(estimateTokensEx('ab')).toBe(1); // (0.5 + 0.75)/2 + 0.25 → round(0.875) = 1
  });

  it('token summaries are consistent aggregates over per-record token counts', () => {
    const records = corpus();
    const stats = computeDatasetStats(records);
    const promptValues = records.map(promptTokens);
    const sorted = [...promptValues].sort((a, b) => a - b);
    expect(stats.tokens.prompt.total).toBe(promptValues.reduce((a, b) => a + b, 0));
    expect(stats.tokens.prompt.mean).toBeCloseTo(promptValues.reduce((a, b) => a + b, 0) / promptValues.length, 1);
    expect(stats.tokens.prompt.median).toBe(sorted[Math.floor(sorted.length / 2)]);
    expect(stats.tokens.prompt.max).toBe(sorted[sorted.length - 1]);
    expect(stats.tokens.prompt.p90).toBeGreaterThanOrEqual(stats.tokens.prompt.median);
    expect(stats.tokens.prompt.p90).toBeLessThanOrEqual(stats.tokens.prompt.max);
  });

  it('single-record datasets collapse mean = median = p90 = max', () => {
    const [record] = corpus();
    const stats = computeDatasetStats([record]);
    expect(stats.tokens.prompt.mean).toBe(promptTokens(record));
    expect(stats.tokens.prompt.median).toBe(promptTokens(record));
    expect(stats.tokens.prompt.p90).toBe(promptTokens(record));
    expect(stats.tokens.prompt.max).toBe(promptTokens(record));
  });
});

describe('rubric coverage', () => {
  it('computes rates by hand over the corpus', () => {
    const records = corpus();
    const stats = computeDatasetStats(records);

    const behavior = stats.rubricCoverage['behavior-persona']!;
    expect(behavior.refusalRate).toBe(0);
    expect(behavior.escalationRate).toBe(0);
    expect(behavior.avgMustInclude).toBe(2); // 2 phrases per fixture
    expect(behavior.toolCallRate).toBe(0);

    const toolUse = stats.rubricCoverage['tool-use']!;
    expect(toolUse.toolCallRate).toBe(1);
    expect(toolUse.avgMustInclude).toBe(1);
    expect(toolUse.refusalRate).toBe(0);

    const refusal = stats.rubricCoverage['refusal-safety']!;
    expect(refusal.refusalRate).toBe(1);

    // Escalation rate via the hitl fixture.
    const withHitl = computeDatasetStats([validRecord('hitl-escalation')]);
    expect(withHitl.rubricCoverage['hitl-escalation']!.escalationRate).toBe(1);
  });

  it('rubricCoverage handles empty inputs', () => {
    expect(rubricCoverage([])).toEqual({ refusalRate: 0, escalationRate: 0, avgMustInclude: 0, toolCallRate: 0 });
  });
});

describe('diversity metrics', () => {
  it('entropyBits matches hand-computed Shannon entropy', () => {
    expect(entropyBits([2, 2])).toBe(1); // 50/50 → 1 bit
    expect(entropyBits([1, 1, 1, 1])).toBe(2); // uniform over 4 → 2 bits
    expect(entropyBits([4])).toBe(0); // degenerate
    expect(entropyBits([1, 1, 1, 1, 1, 1, 1, 1])).toBe(3);
    expect(entropyBits([])).toBe(0);
  });

  it('wordNgrams slides the expected window', () => {
    expect(wordNgrams('a b c d', 2)).toEqual(['a b', 'b c', 'c d']);
    expect(wordNgrams('a b c', 3)).toEqual(['a b c']);
    expect(wordNgrams('a b', 3)).toEqual(['a b']); // shorter than window
    expect(wordNgrams('', 3)).toEqual([]);
  });

  it('uniqueNgramRatio is 1 for fully distinct vocabularies', () => {
    const distinct = [
      validRecord('behavior-persona', { userTurn: 'alpha beta gamma delta', final: 'epsilon zeta eta theta.' }),
      validRecord('channel-etiquette', { userTurn: 'iota kappa lambda mu', final: 'nu xi omicron pi.' }),
    ];
    const div = diversityMetrics(distinct);
    expect(div.uniqueNgramRatio).toBe(1);
  });

  it('uniqueNgramRatio is 0.5 when every trigram appears exactly twice', () => {
    const twin = validRecord('behavior-persona', { userTurn: 'alpha beta gamma delta', final: 'epsilon zeta eta theta.' });
    const other = validRecord('channel-etiquette', {
      userTurn: 'alpha beta gamma delta',
      final: 'epsilon zeta eta theta.',
    });
    const div = diversityMetrics([twin, other]);
    // 12 trigrams total, 6 unique → 0.5.
    expect(div.uniqueNgramRatio).toBe(0.5);
  });

  it('counts distinct contributing templates', () => {
    const a = validRecord('behavior-persona');
    const b = validRecord('behavior-persona', { difficulty: 2 });
    const c = validRecord('tool-use');
    // All fixtures share the same source template id, so uniqueTemplates is 1.
    const div = diversityMetrics([a, b, c]);
    expect(div.uniqueTemplates).toBe(1);
    expect(div.templateEntropyBits).toBe(0);
  });
});

describe('quality-check pass rates', () => {
  it('derives pass/warn rates from the stamped quality checks', () => {
    const a = validRecord('behavior-persona');
    const b = validRecord('tool-use');
    const stamped: DatasetRecord[] = [
      { ...a, qualityChecks: { schema: { status: 'pass' }, 'rubric-self-check': { status: 'pass' } } },
      { ...b, qualityChecks: { schema: { status: 'pass' }, 'rubric-self-check': { status: 'warn', detail: 'edge' } } },
    ];
    const stats = computeDatasetStats(stamped);
    expect(stats.qualityCheckRates['schema']!).toEqual({ passRate: 1, warnRate: 0, count: 2 });
    expect(stats.qualityCheckRates['rubric-self-check']!.passRate).toBe(0.5);
    expect(stats.qualityCheckRates['rubric-self-check']!.warnRate).toBe(0.5);
    expect(stats.qualityCheckRates['rubric-self-check']!.count).toBe(2);
  });
});

describe('preference pair counts', () => {
  it('aggregates pair totals per category', () => {
    const records = corpus();
    const pairs = buildPreferencePairs(records.slice(0, 3));
    const stats = computeDatasetStats(records, pairs);
    expect(stats.pairs.total).toBe(3);
    expect(stats.pairs.byCategory['behavior-persona']).toBe(2);
    expect(stats.pairs.byCategory['tool-use']).toBe(1);
    expect(stats.pairs.byCategory['channel-etiquette']).toBe(0);
  });
});

describe('stats rendering', () => {
  it('renderTable aligns columns and renders separators', () => {
    const table = renderTable(['a', 'bb'], [['x', 'yy']]);
    expect(table.split('\n')).toEqual(['a  bb', '-  --', 'x  yy']);
    const wide = renderTable(['name', 'count'], [['behavior-persona', '12'], ['tool-use', '7']]);
    expect(wide.split('\n')[1]).toBe('----------------  -----'); // 'behavior-persona' is 16 chars
    expect(wide.split('\n')[2]!.startsWith('behavior-persona  12')).toBe(true);
    expect(wide.split('\n')[3]!.startsWith('tool-use          7')).toBe(true);
  });

  it('bar() renders proportional blocks', () => {
    expect(bar(5, 10, 24)).toBe('█'.repeat(12) + '░'.repeat(12));
    expect(bar(0, 10, 6)).toBe('░'.repeat(6));
    expect(bar(10, 10, 6)).toBe('█'.repeat(6));
    expect(bar(1, 0, 6)).toBe('');
  });

  it('renderStatsText emits every section with the corpus numbers', () => {
    const records = corpus();
    const pairs = buildPreferencePairs(records.slice(0, 2));
    const stats: DatasetStats = computeDatasetStats(records, pairs);
    const text = renderStatsText(stats);
    expect(text).toContain('RSIRALS training dataset — 5 records, 2 preference pairs');
    expect(text).toContain('Category distribution');
    expect(text).toContain('behavior-persona');
    expect(text).toContain('Mode distribution');
    expect(text).toContain('Difficulty histogram');
    expect(text).toContain('Token estimates (core heuristic tokenizer)');
    expect(text).toContain('Rubric coverage matrix (per category)');
    expect(text).toContain('Diversity metrics (per category)');
    expect(text).toContain('Quality-check pass rates');
    expect(text).toContain('█'); // histogram bars rendered
  });

  it('renderStatsText on an empty dataset still renders all sections', () => {
    const text = renderStatsText(computeDatasetStats([]));
    expect(text).toContain('RSIRALS training dataset — 0 records, 0 preference pairs');
    expect(text).toContain('Category distribution');
    expect(text).toContain('-'); // placeholder cells for absent categories
  });

  it('statsToJson round-trips through JSON with the same content', () => {
    const stats = computeDatasetStats(corpus());
    const json = statsToJson(stats);
    expect(JSON.parse(JSON.stringify(json))).toEqual(JSON.parse(JSON.stringify(stats)));
    expect(json.totalRecords).toBe(5);
  });
});
