/**
 * FinOps reporting: roll up the model-clients CostLedger into per-layer,
 * per-provider, per-day spend; enforce budgets with alert thresholds;
 * produce a markdown-ready report. SAGE/paper-agnostic; part of ops docs.
 */
import type { CostLedger, SpendRow, CostEntry } from '../model-clients/pricing.js';

/** Budget definition: max spend per scope per window. */
export interface Budget {
  /** Scope key: layer ('l1'..), provider, model, '*' for total. */
  scope: string;
  /** Scope dimension to match. */
  dimension: 'layer' | 'provider' | 'model' | 'total';
  /** Max spend USD per window. */
  limitUsd: number;
  /** Alert thresholds (fractions of limit, default [0.5, 0.8, 1.0]). */
  alertFractions?: number[];
  /** Window (default rolling 'day'). */
  windowMs?: number;
}

export type BudgetLevel = 'ok' | 'warn' | 'alert' | 'exceeded';

export interface BudgetStatus {
  budget: string;
  spentUsd: number;
  limitUsd: number;
  utilization: number;
  level: BudgetLevel;
  /** Alerts that fired at this utilization. */
  alerts: number[];
}

export interface FinOpsReport {
  generatedAt: number;
  totalCostUsd: number;
  totalTokens: { input: number; output: number };
  byLayer: SpendRow[];
  byProvider: SpendRow[];
  byModel: SpendRow[];
  byDay: SpendRow[];
  budgets: BudgetStatus[];
}

/** Attribution: purpose prefix 'l1', 'l2', 'l3', 'l4', or 'l1.reflection'. */
function layerOf(entry: CostEntry): string {
  const first = entry.purpose.split('.')[0] ?? 'other';
  return /^l[1-4]$/.test(first) ? first : entry.purpose.startsWith('agent') ? 'agent' : first;
}

/**
 * FinOpsReporter over a CostLedger. `report()` builds rollups;
 * `budgetStatuses()` evaluates budgets against windowed spend;
 * `assertWithinBudgets()` throws when a total budget is exceeded (fail-closed
 * cost guard).
 */
export class FinOpsReporter {
  private readonly budgets: Budget[];

  constructor(
    private readonly ledger: CostLedger,
    budgets: Budget[] = [],
  ) {
    this.budgets = budgets;
  }

  /** Register/update a budget. */
  registerBudget(budget: Budget): void {
    const idx = this.budgets.findIndex((b) => b.scope === budget.scope && b.dimension === budget.dimension);
    if (idx >= 0) this.budgets[idx] = budget;
    else this.budgets.push(budget);
  }

  /** Spend rows for one budget within its window. */
  private spendFor(budget: Budget): number {
    const now = Date.now();
    const windowMs = budget.windowMs ?? 24 * 60 * 60 * 1000;
    const entries = this.ledger.all().filter((e) => now - e.at <= windowMs);
    const match = (e: CostEntry): boolean => {
      switch (budget.dimension) {
        case 'layer':
          return layerOf(e) === budget.scope;
        case 'provider':
          return e.provider === budget.scope;
        case 'model':
          return e.model === budget.scope;
        case 'total':
          return true;
      }
    };
    return entries.filter(match).reduce((s, e) => s + e.costUsd, 0);
  }

  /** Evaluate all budgets. */
  budgetStatuses(): BudgetStatus[] {
    return this.budgets.map((b) => {
      const spent = this.spendFor(b);
      const utilization = b.limitUsd > 0 ? spent / b.limitUsd : 0;
      const fractions = b.alertFractions ?? [0.5, 0.8, 1.0];
      const level: BudgetLevel =
        utilization >= 1 ? 'exceeded' : utilization >= 0.8 ? 'alert' : utilization >= 0.5 ? 'warn' : 'ok';
      return {
        budget: `${b.dimension}:${b.scope}`,
        spentUsd: Number(spent.toFixed(6)),
        limitUsd: b.limitUsd,
        utilization: Number(utilization.toFixed(4)),
        level,
        alerts: fractions.filter((f) => utilization >= f),
      };
    });
  }

  /**
   * Throw a typed error when any budget is 'exceeded' (when `strict`) —
   * used by the rollout loop to stop runaway spend.
   */
  checkBudgets(strict = false): BudgetStatus[] {
    const statuses = this.budgetStatuses();
    if (strict) {
      const exceeded = statuses.filter((s) => s.level === 'exceeded');
      if (exceeded.length > 0) {
        const err = new Error(
          `budget exceeded: ${exceeded.map((s) => `${s.budget} (${(s.utilization * 100).toFixed(0)}%)`).join(', ')}`,
        );
        err.name = 'BudgetExceededError';
        throw err;
      }
    }
    return statuses;
  }

  /** Full rollup report. */
  report(): FinOpsReport {
    const totals = this.ledger.totalTokens();
    return {
      generatedAt: Date.now(),
      totalCostUsd: Number(this.ledger.totalCost().toFixed(6)),
      totalTokens: totals,
      byLayer: this.ledger.spendByPurpose(),
      byProvider: this.ledger.spendByProvider(),
      byModel: this.ledger.spendByModel(),
      byDay: this.ledger.spendByDay(),
      budgets: this.budgetStatuses(),
    };
  }

  /** Markdown table report for ops docs. */
  renderMarkdown(): string {
    const r = this.report();
    const row = (s: SpendRow): string =>
      `| ${s.key} | ${s.calls} | ${s.inputTokens} | ${s.outputTokens} | $${s.costUsd.toFixed(4)} |`;
    const table = (title: string, rows: SpendRow[]): string =>
      [`### ${title}`, '', '| key | calls | input tok | output tok | cost |', '|---|---|---|---|---|', ...rows.map(row), ''].join('\n');
    const budgetLines = r.budgets.length
      ? ['### Budgets', '', ...r.budgets.map((b) => `- ${b.budget} $${b.spentUsd.toFixed(4)} / $${b.limitUsd} (${(b.utilization * 100).toFixed(1)}%) — ${b.level}`), '']
      : [];
    return [
      `# FinOps report (generated ${new Date(r.generatedAt).toISOString()})`,
      '',
      `Total: **$${r.totalCostUsd.toFixed(4)}** over ${r.totalTokens.input + r.totalTokens.output} tokens`,
      '',
      ...budgetLines,
      table('By layer', r.byLayer),
      table('By provider', r.byProvider),
      table('By model', r.byModel),
      table('By day', r.byDay),
    ].join('\n');
  }
}
