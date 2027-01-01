// Budget guardrails for L3 (engine-level hard stops): a hierarchical token
// accountant that can never be exceeded — charge() throws past the hard cap.

import { estimateTokens } from './base.js';
import { BudgetExceededError } from './errors.js';

export interface BudgetConfig {
  /** Hard cap in tokens across the whole engine lifetime. */
  readonly totalTokens: number;
  /** Soft warning ratio (0..1) at which 'l3/budget.warning' fires. */
  readonly warningRatio?: number;
}

export interface BudgetSnapshot {
  readonly used: number;
  readonly limit: number;
  readonly remaining: number;
  readonly exhausted: boolean;
}

export interface TokenSource {
  charge(tokens: number, source: string): void;
  chargeText(text: string, source: string): void;
  snapshot(): BudgetSnapshot;
  tryReserve(tokens: number, source: string): boolean;
}

type EmitBudgetEvent = (event: 'warning' | 'stop', used: number, limit: number, reason: string) => void;

export class BudgetGuard implements TokenSource {
  private used = 0;
  private readonly perSource = new Map<string, number>();
  private warned = false;

  constructor(
    private readonly config: BudgetConfig,
    private readonly emit: EmitBudgetEvent = () => undefined,
  ) {
    if (config.totalTokens <= 0) {
      throw new BudgetExceededError({ reason: 'non-positive totalTokens' });
    }
  }

  get limit(): number {
    return this.config.totalTokens;
  }

  charge(tokens: number, source: string): void {
    if (!Number.isFinite(tokens) || tokens < 0) return;
    const next = this.used + tokens;
    if (next > this.config.totalTokens) {
      const over = next - this.config.totalTokens;
      this.emit('stop', this.config.totalTokens, this.config.totalTokens, `hard cap exceeded by ${over} tokens at ${source}`);
      throw new BudgetExceededError({ source, requested: tokens, used: this.used, limit: this.config.totalTokens });
    }
    this.used = next;
    this.perSource.set(source, (this.perSource.get(source) ?? 0) + tokens);
    const ratio = this.used / this.config.totalTokens;
    const warnAt = this.config.warningRatio ?? 0.8;
    if (!this.warned && ratio >= warnAt) {
      this.warned = true;
      this.emit('warning', this.used, this.config.totalTokens, `usage reached ${(ratio * 100).toFixed(1)}%`);
    }
    if (ratio >= 1) {
      this.emit('stop', this.used, this.config.totalTokens, 'budget exactly consumed');
    }
  }

  chargeText(text: string, source: string): void {
    this.charge(estimateTokens(text), source);
  }

  tryReserve(tokens: number, source: string): boolean {
    if (this.used + tokens > this.config.totalTokens) return false;
    this.charge(tokens, source);
    return true;
  }

  snapshot(): BudgetSnapshot {
    return {
      used: this.used,
      limit: this.config.totalTokens,
      remaining: Math.max(0, this.config.totalTokens - this.used),
      exhausted: this.used >= this.config.totalTokens,
    };
  }

  usageBySource(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.perSource);
  }
}

/** Composes a per-run allowance against a parent guard — child hard-stops
 * first so one runaway sub-run cannot starve siblings. */
export class ScopedBudget {
  private scopeTokens: number;

  constructor(
    private readonly parent: TokenSource,
    scopeTokens: number,
    private readonly scopeName: string,
  ) {
    this.scopeTokens = scopeTokens;
  }

  charge(tokens: number, source: string): void {
    if (tokens > this.scopeTokens) {
      throw new BudgetExceededError({ scope: this.scopeName, requested: tokens, scopeLimit: this.scopeTokens });
    }
    this.parent.charge(tokens, `${this.scopeName}:${source}`);
    this.scopeTokens -= tokens;
  }

  chargeText(text: string, source: string): void {
    this.charge(Math.ceil(text.length / 4), source);
  }

  remaining(): number {
    return this.scopeTokens;
  }

  exhausted(): boolean {
    return this.scopeTokens <= 0;
  }
}
