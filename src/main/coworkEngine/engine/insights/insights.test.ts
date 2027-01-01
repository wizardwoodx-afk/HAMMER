import { describe, expect, it } from 'vitest';
import {
  ALERT_OPS,
  BUDGET_SCOPES,
  CSV_COLUMNS,
  DEFAULT_INSIGHTS_CONFIG,
  MAX_BURN,
  MS_PER_DAY,
  MS_PER_HOUR,
  QueryParseError,
  bucketGrid,
  budgetWindowBounds,
  buildSeries,
  clampTopLimit,
  compareWithOp,
  computeBurnRates,
  csvEscape,
  csvParse,
  csvLine,
  evaluateObjective,
  evaluateQuery,
  evalCondition,
  gridIsContiguous,
  isBreached,
  normalizeRange,
  parseQuery,
  rankTop,
  ruleDedupeKey,
  toExportRecord,
  tokenizeQuery,
  tryParseQuery,
  validateAlertRule,
  validateBudgetInput,
  validateObjective,
  type ActivityFact,
  type FactKind,
} from './index';

function fact(overrides: Partial<ActivityFact> = {}): ActivityFact {
  return {
    id: 'f1',
    ts: MS_PER_HOUR,
    actorId: 'actor-a',
    objectiveId: 'obj-1',
    model: 'model-a',
    provider: 'provider-a',
    kind: 'model',
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsdMicros: 1_500_000,
    tool: null,
    ok: null,
    durationMs: null,
    purpose: null,
    detail: {},
    sourceEventId: 'evt-1',
    sourceSeq: 1,
    ingestedAt: MS_PER_HOUR,
    ...overrides,
  };
}

describe('bucket grid and series', () => {
  it('zero-fills every bucket between the range edges', () => {
    const { slots, width, merged } = bucketGrid(0, 3 * MS_PER_HOUR - 1, 'hour', 10);
    expect(merged).toBe(1);
    expect(width).toBe(MS_PER_HOUR);
    expect(slots.map((slot) => slot.start)).toEqual([0, MS_PER_HOUR, 2 * MS_PER_HOUR]);
    expect(gridIsContiguous(slots)).toBe(true);
  });

  it('downsamples by the smallest merge factor that fits the point cap', () => {
    const { slots, merged, width } = bucketGrid(0, 10 * MS_PER_DAY, 'hour', 10);
    expect(merged).toBe(25);
    expect(width).toBe(25 * MS_PER_HOUR);
    expect(slots.length).toBeLessThanOrEqual(10);
    expect(gridIsContiguous(slots)).toBe(true);
  });

  it('accumulates token metrics into the containing bucket and leaves gaps at zero', () => {
    const facts = [
      fact({ id: 'a', ts: 10 * 60_000, inputTokens: 10, outputTokens: 5 }),
      fact({ id: 'b', ts: 2 * MS_PER_HOUR + 60_000, inputTokens: 7, outputTokens: 3 }),
      fact({ id: 'c', ts: MS_PER_HOUR + 60_000, kind: 'error' as FactKind }),
    ];
    const series = buildSeries('tokens', facts, { from: 0, to: 3 * MS_PER_HOUR - 1 }, 'hour', DEFAULT_INSIGHTS_CONFIG, 3 * MS_PER_HOUR);
    expect(series.map((point) => point.value)).toEqual([15, 0, 10]);
    expect(series.map((point) => point.t)).toEqual([0, MS_PER_HOUR, 2 * MS_PER_HOUR]);
  });

  it('converts cost micros to decimals exactly once', () => {
    const facts = [fact({ ts: 30 * 60_000, costUsdMicros: 1_500_000 })];
    const series = buildSeries('cost', facts, { from: 0, to: MS_PER_HOUR - 1 }, 'hour', DEFAULT_INSIGHTS_CONFIG, MS_PER_HOUR);
    expect(series[0]?.value).toBe(1.5);
  });

  it('normalizes inverted, future-dated and oversized ranges', () => {
    const cfg = DEFAULT_INSIGHTS_CONFIG;
    const swapped = normalizeRange({ from: 200, to: 100 }, 1_000, cfg);
    expect(swapped).toEqual({ from: 100, to: 200 });
    const future = normalizeRange({ from: 0, to: 100_000 }, 1_000, cfg);
    expect(future.to).toBe(1_000 + cfg.maxLookaheadMs);
    const wide = 401 * MS_PER_DAY;
    const clamped = normalizeRange({ from: 0, to: wide }, wide, cfg);
    expect(clamped.to - clamped.from).toBe(cfg.maxRangeSpanMs);
  });
});

describe('ranking', () => {
  it('ranks tools by call count with deterministic key tie-breaking', () => {
    const facts = [
      fact({ id: '1', kind: 'tool', tool: 'b', ts: 1 }),
      fact({ id: '2', kind: 'tool', tool: 'a', ts: 2 }),
      fact({ id: '3', kind: 'tool', tool: 'b', ts: 3 }),
      fact({ id: '4', kind: 'tool', tool: 'a', ts: 4 }),
      fact({ id: '5', kind: 'tool', tool: 'c', ts: 5 }),
      fact({ id: '6', kind: 'tool', tool: null, ts: 6 }),
    ];
    const ranked = rankTop('tools', facts, 0, 10, 3, 100);
    expect(ranked.map((entry) => entry.key)).toEqual(['a', 'b', '(unassigned)']);
    expect(ranked[0]?.value).toBe(2);
    expect(ranked[0]?.detail['calls']).toBe(2);
  });

  it('groups unassigned dimension values instead of dropping facts', () => {
    const facts = [
      fact({ id: '1', kind: 'tool', tool: null, ts: 1 }),
      fact({ id: '2', kind: 'tool', tool: null, ts: 2 }),
    ];
    const ranked = rankTop('tools', facts, 0, 10, 5, 100);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.key).toBe('(unassigned)');
    expect(ranked[0]?.value).toBe(2);
  });

  it('clamps limits to a usable integer range', () => {
    expect(clampTopLimit(0, 100)).toBe(1);
    expect(clampTopLimit(1000, 100)).toBe(100);
    expect(clampTopLimit(Number.NaN, 100)).toBe(10);
  });
});

describe('objective burn evaluation', () => {
  it('computes fast and slow burn against the allowed budget pace', () => {
    const burns = computeBurnRates({
      comparison: 'lte',
      target: 10,
      current: 1,
      fastValue: 1,
      slowValue: 1,
      windowMs: 24 * MS_PER_HOUR,
      burnFastMs: MS_PER_HOUR,
      burnSlowMs: 6 * MS_PER_HOUR,
    });
    expect(burns.fast).toBeCloseTo(2.4, 5);
    expect(burns.slow).toBeCloseTo(0.4, 5);
  });

  it('caps zero-budget and gte-deficit burns at the JSON-safe ceiling', () => {
    const zero = computeBurnRates({
      comparison: 'lte',
      target: 0,
      current: 1,
      fastValue: 0,
      slowValue: 0,
      windowMs: 24 * MS_PER_HOUR,
      burnFastMs: MS_PER_HOUR,
      burnSlowMs: 6 * MS_PER_HOUR,
    });
    expect(zero.fast).toBe(MAX_BURN);
    const gte = computeBurnRates({
      comparison: 'gte',
      target: 24,
      current: 2,
      fastValue: 0.5,
      slowValue: 3,
      windowMs: 24 * MS_PER_HOUR,
      burnFastMs: MS_PER_HOUR,
      burnSlowMs: 6 * MS_PER_HOUR,
    });
    expect(gte.fast).toBeCloseTo(0.5, 5);
    expect(gte.slow).toBeCloseTo(0.5, 5);
  });

  it('marks a healthy objective as breached when burn is high', () => {
    const definition = {
      name: 'error ceiling',
      metric: 'errors' as const,
      target: 5,
      comparison: 'lte' as const,
      windowMs: 24 * MS_PER_HOUR,
    };
    const checked = validateObjective(definition);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const record = evaluateObjective(checked.value, 'obj-1', () => 3, DEFAULT_INSIGHTS_CONFIG, 24 * MS_PER_HOUR);
    expect(record.healthy).toBe(true);
    expect(record.errorBudgetRemaining).toBe(2);
    expect(record.burnRate).toBeGreaterThan(1);
    expect(isBreached(record)).toBe(true);
  });

  it('rejects malformed definitions', () => {
    expect(validateObjective({ name: '', metric: 'errors', target: 1, comparison: 'lte', windowMs: 1000 }).ok).toBe(false);
    expect(validateObjective({ name: 'x', metric: 'errors', target: -1, comparison: 'lte', windowMs: 1000 }).ok).toBe(false);
  });
});

describe('query language', () => {
  it('tokenizes keywords, strings, numbers and operators with positions', () => {
    const tokens = tokenizeQuery("select cost where tokens >= 10 and actor == 'a'");
    expect(tokens[0]).toMatchObject({ kind: 'keyword', text: 'select', index: 0 });
    expect(tokens.find((token) => token.kind === 'string')).toMatchObject({ value: 'a' });
    expect(tokens.find((token) => token.text === '>=')?.kind).toBe('op');
    expect(tokens[tokens.length - 1]?.kind).toBe('eof');
  });

  it('parses clauses and reports exact positions on malformed input', () => {
    const parsed = parseQuery("select cost by actor where tokens >= 10 and not kind == 'tool' bucket day limit 5");
    expect(parsed.metrics).toEqual(['cost']);
    expect(parsed.dimensions).toEqual(['actor']);
    expect(parsed.bucket).toBe('day');
    expect(parsed.limit).toBe(5);
    const bad = tryParseQuery('select cost where actor ~= 1');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.diagnostics[0]?.index).toBe(24);
    expect(() => parseQuery('select cost where actor ==')).toThrow(QueryParseError);
  });

  it('evaluates and/or/not/in conditions against facts', () => {
    const parsed = parseQuery("select events where actor == 'actor-a' and (kind == 'tool' or tokens > 100)");
    expect(parsed.filter).toBeDefined();
    const expr = parsed.filter as NonNullable<typeof parsed.filter>;
    expect(evalCondition(expr, fact({ kind: 'tool', actorId: 'actor-a' }))).toBe(true);
    expect(evalCondition(expr, fact({ kind: 'model', actorId: 'actor-a', inputTokens: 1, outputTokens: 0 }))).toBe(false);
    expect(evalCondition(expr, fact({ kind: 'model', actorId: 'actor-b' }))).toBe(false);
    const inQuery = parseQuery("select events where kind in ('tool', 'error')");
    expect(evalCondition(inQuery.filter as NonNullable<typeof inQuery.filter>, fact({ kind: 'error' }))).toBe(true);
  });

  it('groups, orders and buckets query results', () => {
    const facts = [
      fact({ id: '1', kind: 'tool', tool: 'a', ts: MS_PER_HOUR }),
      fact({ id: '2', kind: 'tool', tool: 'b', ts: MS_PER_HOUR }),
      fact({ id: '3', kind: 'tool', tool: 'b', ts: MS_PER_HOUR }),
      fact({ id: '4', kind: 'tool', tool: 'c', ts: 2 * MS_PER_HOUR }),
    ];
    const ranked = evaluateQuery('select events by tool', facts, DEFAULT_INSIGHTS_CONFIG, undefined, 3 * MS_PER_HOUR);
    expect(ranked.columns).toEqual(['tool', 'events']);
    expect(ranked.rows[0]).toEqual(['b', 2]);
    expect(ranked.source).toBe('ledger');
    const bucketed = evaluateQuery('select events bucket hour', facts, DEFAULT_INSIGHTS_CONFIG, undefined, 3 * MS_PER_HOUR);
    expect(bucketed.columns).toEqual(['t', 'events']);
    expect(bucketed.rows.length).toBe(2);
    expect(bucketed.rows[0]?.[0]).toBe(MS_PER_HOUR);
  });
});

describe('export, alerts and budgets', () => {
  it('round-trips CSV fields containing quotes, commas and newlines', () => {
    expect(csvEscape('a,b"c\nd')).toBe('"a,b""c\nd"');
    expect(csvEscape(null)).toBe('');
    const record = toExportRecord(fact({ detail: { note: 'a,b' } }));
    const parsed = csvParse([CSV_COLUMNS.join(','), csvLine(record)].join('\n'));
    expect(parsed).toHaveLength(2);
    expect(parsed[1]?.[0]).toBe('f1');
    expect(parsed[1]?.[CSV_COLUMNS.length - 1]).toContain('a,b');
  });

  it('applies alert operators and validates rules', () => {
    expect(ALERT_OPS).toHaveLength(5);
    expect(compareWithOp('>', 6, 5)).toBe(true);
    expect(compareWithOp('<=', 5, 5)).toBe(true);
    expect(compareWithOp('==', 5, 6)).toBe(false);
    expect(ruleDedupeKey('r1')).toBe('rule:r1');
    const checked = validateAlertRule({ name: 'burst', metric: 'errors', op: '>', threshold: 5, windowMs: 3600000, dedupeMs: 0 });
    expect(checked.ok).toBe(true);
    expect(validateAlertRule({ name: '', metric: 'errors', op: '>', threshold: 5, windowMs: 1000, dedupeMs: 0 }).ok).toBe(false);
  });

  it('validates budgets and derives UTC window bounds', () => {
    expect(BUDGET_SCOPES).toEqual(['global', 'actor', 'objective']);
    expect(validateBudgetInput({ scope: 'global', limitUsd: 10, window: 'day', action: 'warn' }).ok).toBe(true);
    expect(validateBudgetInput({ scope: 'actor', limitUsd: 10, window: 'day', action: 'warn' }).ok).toBe(false);
    const now = Date.UTC(2026, 0, 15, 12);
    expect(budgetWindowBounds('day', now).from).toBe(Date.UTC(2026, 0, 15));
    expect(budgetWindowBounds('month', now).from).toBe(Date.UTC(2026, 0, 1));
    expect(budgetWindowBounds('total', now).from).toBe(0);
  });
});
