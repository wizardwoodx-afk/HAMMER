/** FinOps: pricing math, ledger rollups, budgets, alerts, markdown report. */
import { describe, expect, it } from 'vitest';
import { CostLedger, completionCost, registerPricing, PRICING } from '../../src/infra/model-clients/pricing.js';
import { FinOpsReporter } from '../../src/infra/telemetry/finops.js';

describe('pricing math', () => {
  it('computes cost from published per-million rates with cache discount', () => {
    // claude-sonnet-4-5: $3/M in, $15/M out, cacheRead $0.3/M
    const cost = completionCost('claude-sonnet-4-5', { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0 });
    expect(cost).toBeCloseTo(3 + 1.5, 6);
    const withCache = completionCost('claude-sonnet-4-5', { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 500_000 });
    expect(withCache).toBeCloseTo(0.5 * 3 + 0.5 * 0.3, 6);
    // unknown model falls back to a conservative table
    expect(completionCost('unknown-model', { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0 })).toBe(3);
  });

  it('registerPricing overrides entries', () => {
    registerPricing('test-model-x', { input: 1, output: 2 });
    expect(completionCost('test-model-x', { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0 })).toBe(3);
  });
});

describe('CostLedger', () => {
  it('records entries with purpose + provider rollups', () => {
    const ledger = new CostLedger();
    ledger.record({ clientId: 'a', provider: 'anthropic', model: 'claude-haiku-4', usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0 }, purpose: 'l1.reflection' });
    ledger.record({ clientId: 'b', provider: 'openai', model: 'gpt-5', usage: { inputTokens: 2000, outputTokens: 100, cacheReadTokens: 0 }, purpose: 'l3.distill.teacher' });
    ledger.record({ clientId: 'b', provider: 'openai', model: 'gpt-5', usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 }, purpose: 'l3.distill.teacher' });
    expect(ledger.all().length).toBe(3);
    expect(ledger.totalCost()).toBeGreaterThan(0);
    expect(ledger.totalTokens()).toEqual({ input: 4000, output: 700 });
    const byProvider = ledger.spendByProvider();
    expect(byProvider[0]!.key).toBe('openai'); // 3000 input tokens cost more than haiku
    const byLayer = ledger.spendByPurpose();
    expect(byLayer.map((r) => r.key).sort()).toEqual(['l1', 'l3']);
    const full = ledger.spendByPurpose(true);
    expect(full.find((r) => r.key === 'l3.distill.teacher')!.calls).toBe(2);
    expect(ledger.forPurpose('l3.distill').length).toBe(2);
    expect(ledger.spendByDay().length).toBe(1);
  });
});

describe('FinOpsReporter', () => {
  const ledger = () => {
    const l = new CostLedger();
    l.record({ clientId: 'c', provider: 'p1', model: 'm1', usage: { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0 }, purpose: 'l1.reflection', at: Date.now() });
    l.record({ clientId: 'c', provider: 'p1', model: 'm1', usage: { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0 }, purpose: 'l2.training', at: Date.now() });
    l.record({ clientId: 'c', provider: 'p2', model: 'm2', usage: { inputTokens: 4000, outputTokens: 0, cacheReadTokens: 0 }, purpose: 'l3.distill', at: Date.now() });
    return l;
  };

  it('builds a full rollup report', () => {
    const rep = new FinOpsReporter(ledger(), []).report();
    expect(rep.totalCostUsd).toBeGreaterThan(0);
    expect(rep.byLayer.map((r) => r.key).sort()).toEqual(['l1', 'l2', 'l3']);
    expect(rep.byProvider.length).toBe(2);
    expect(rep.byDay.length).toBe(1);
    expect(rep.totalTokens.input).toBe(6000);
  });

  it('budget levels: ok → warn → alert → exceeded', () => {
    const l = ledger();
    const rep = new FinOpsReporter(l, [{ scope: 'l3', dimension: 'layer', limitUsd: completionCost('m2', { inputTokens: 4000, outputTokens: 0, cacheReadTokens: 0 }) }]);
    expect(rep.budgetStatuses()[0]!.level).toBe('exceeded');
    expect(rep.budgetStatuses()[0]!.alerts).toContain(1.0);
    const rep2 = new FinOpsReporter(l, [{ scope: 'l1', dimension: 'layer', limitUsd: 1000 }]);
    expect(rep2.budgetStatuses()[0]!.level).toBe('ok');
    // registerBudget at runtime
    rep2.registerBudget({ scope: 'l1', dimension: 'layer', limitUsd: 0.001 });
    expect(rep2.budgetStatuses().find((b) => b.budget === 'layer:l1')!.level).toBe('exceeded');
  });

  it('checkBudgets(strict) throws on exceeded budgets', () => {
    const l = ledger();
    const cost = completionCost('m2', { inputTokens: 4000, outputTokens: 0, cacheReadTokens: 0 });
    const rep = new FinOpsReporter(l, [{ scope: 'l3', dimension: 'layer', limitUsd: cost }]);
    expect(() => rep.checkBudgets(true)).toThrow(/budget exceeded/);
  });

  it('renders markdown tables', () => {
    const md = new FinOpsReporter(ledger(), [{ scope: '*', dimension: 'total', limitUsd: 100 }]).renderMarkdown();
    expect(md).toContain('# FinOps report');
    expect(md).toContain('By layer');
    expect(md).toContain('By provider');
    expect(md).toContain('### Budgets');
    expect(md).toMatch(/total:\* \$[\d.]+ \/ \$100/);
    expect(PRICING['claude-haiku-4']!.output).toBe(4);
  });
});
