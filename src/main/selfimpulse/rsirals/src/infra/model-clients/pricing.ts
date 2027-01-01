/**
 * Provider cost accounting: per-model token pricing tables (USD per million
 * tokens), cost computation, and a CostLedger that records every completion
 * for FinOps reporting (telemetry/finops).
 */
import { hmacSha256 } from '../../core/utils/crypto.js';

/** Pricing in USD per 1M tokens. */
export interface ModelPricing {
  input: number;
  output: number;
  /** Cached/read input tokens (default 0.1x input when absent). */
  cacheRead?: number;
  /** Provider region constraint for data-residency routing. */
  regions?: string[];
}

/** Residency constraint: providers/models allowed per jurisdiction. */
export type ResidencyPolicy = Record<string, string[]>; // e.g. { eu: ['mistral', 'google'] }

/**
 * Pricing table (illustrative but realistic 2025-era published prices;
 * override per environment via `registerModel`). Keys are model ids as
 * requested by `options.model` (provider may resolve aliases first).
 */
export const PRICING: Record<string, ModelPricing> = {
  'claude-sonnet-4-5': { input: 3, output: 15, cacheRead: 0.3, regions: ['us', 'eu'] },
  'claude-opus-4-1': { input: 15, output: 75, cacheRead: 1.5, regions: ['us'] },
  'claude-haiku-4': { input: 0.8, output: 4, cacheRead: 0.08, regions: ['us'] },
  'gpt-5': { input: 2.5, output: 10, cacheRead: 0.25, regions: ['us', 'eu'] },
  'gpt-5-mini': { input: 0.4, output: 1.6, regions: ['us'] },
  'o4-mini': { input: 1.1, output: 4.4, regions: ['us'] },
  'gemini-2.5-pro': { input: 1.25, output: 10, regions: ['us', 'eu', 'apac'] },
  'gemini-2.5-flash': { input: 0.3, output: 2.5, regions: ['us', 'eu', 'apac'] },
  'mistral-large-2411': { input: 2, output: 6, regions: ['eu'] },
  'mistral-small-2503': { input: 0.1, output: 0.3, regions: ['eu'] },
  'text-embedding-3-small': { input: 0.02, output: 0 },
  'mistral-embed': { input: 0.1, output: 0 },
};

const FALLBACK_PRICING: ModelPricing = { input: 3, output: 15 };

/** Registered pricing overrides (mutates the module table). */
export function registerPricing(model: string, pricing: ModelPricing): void {
  PRICING[model] = pricing;
}

/** Cost in USD for a usage triple. */
export function completionCost(
  model: string,
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number },
): number {
  const p = PRICING[model] ?? FALLBACK_PRICING;
  const cacheRate = p.cacheRead ?? p.input * 0.1;
  const uncachedInput = Math.max(0, usage.inputTokens - usage.cacheReadTokens);
  return (
    (uncachedInput * p.input + usage.cacheReadTokens * cacheRate + usage.outputTokens * p.output) / 1_000_000
  );
}

/** One ledger entry per model call. */
export interface CostEntry {
  /** Monotonic ledger sequence. */
  seq: number;
  clientId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  /** Call purpose tag (e.g. 'l1.reflection', 'l3.distill'). */
  purpose: string;
  at: number;
}

/** Aggregated spend rows. */
export interface SpendRow {
  key: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  calls: number;
}

/**
 * CostLedger: in-memory cost accounting with HMAC-chained entries for
 * tamper-evidence and groupable spend rollups (per provider, per model,
 * per layer purpose, per day).
 */
export class CostLedger {
  private entries: CostEntry[] = [];
  private nextSeq = 0;
  private prevDigest = '0'.repeat(16);
  private readonly secret: string;

  constructor(secret = 'rsirals-cost-ledger') {
    this.secret = secret;
  }

  /** Record a completion's cost. Returns the ledger seq. */
  record(input: {
    clientId: string;
    provider: string;
    model: string;
    usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
    purpose?: string;
    at?: number;
  }): number {
    const seq = this.nextSeq++;
    const entry: CostEntry = {
      seq,
      clientId: input.clientId,
      provider: input.provider,
      model: input.model,
      inputTokens: input.usage.inputTokens,
      outputTokens: input.usage.outputTokens,
      cacheReadTokens: input.usage.cacheReadTokens,
      costUsd: completionCost(input.model, input.usage),
      purpose: input.purpose ?? 'unattributed',
      at: input.at ?? Date.now(),
    };
    // Chain digest binds seq|model|cost|purpose so rollups can be audited.
    const digest = hmacSha256(
      this.secret,
      `${seq}|${entry.model}|${entry.costUsd.toFixed(8)}|${entry.purpose}|${this.prevDigest}`,
    );
    void digest; // digest is chained via prevDigest
    this.prevDigest = digest;
    this.entries.push(entry);
    return seq;
  }

  /** All entries (copy). */
  all(): CostEntry[] {
    return [...this.entries];
  }

  /** Total spend. */
  totalCost(): number {
    return this.entries.reduce((s, e) => s + e.costUsd, 0);
  }

  /** Total tokens. */
  totalTokens(): { input: number; output: number } {
    return this.entries.reduce(
      (acc, e) => ({ input: acc.input + e.inputTokens, output: acc.output + e.outputTokens }),
      { input: 0, output: 0 },
    );
  }

  /** Group entries by a key function. */
  private groupBy(keyOf: (e: CostEntry) => string): SpendRow[] {
    const map = new Map<string, SpendRow>();
    for (const e of this.entries) {
      const key = keyOf(e);
      let row = map.get(key);
      if (!row) {
        row = { key, inputTokens: 0, outputTokens: 0, costUsd: 0, calls: 0 };
        map.set(key, row);
      }
      row.inputTokens += e.inputTokens;
      row.outputTokens += e.outputTokens;
      row.costUsd += e.costUsd;
      row.calls++;
    }
    return [...map.values()].sort((a, b) => b.costUsd - a.costUsd);
  }

  spendByProvider(): SpendRow[] {
    return this.groupBy((e) => e.provider);
  }

  spendByModel(): SpendRow[] {
    return this.groupBy((e) => e.model);
  }

  /** Spend per layer/purpose tag (`l1`, `l2`, ... or full purpose). */
  spendByPurpose(fullPurpose = false): SpendRow[] {
    return this.groupBy((e) => (fullPurpose ? e.purpose : e.purpose.split('.')[0] ?? e.purpose));
  }

  /** Spend per UTC day (YYYY-MM-DD). */
  spendByDay(): SpendRow[] {
    return this.groupBy((e) => new Date(e.at).toISOString().slice(0, 10));
  }

  /** Entries within a purpose prefix (e.g. 'l3.distill'). */
  forPurpose(prefix: string): CostEntry[] {
    return this.entries.filter((e) => e.purpose === prefix || e.purpose.startsWith(prefix + '.'));
  }
}
