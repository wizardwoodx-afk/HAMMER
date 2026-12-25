/**
 * shared/types/budget.ts — Budget grants and the spend ledger.
 */

import type { Iso8601, PrefixedId } from './ids';

/** One budget grant (issued at spawn). */
export interface BudgetGrant {
  readonly grantId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly parentGrantId: PrefixedId | null;
  readonly tokenBudget: number;
  readonly tokenSpent: number;
  readonly costBudget: number;
  readonly costSpent: number;
  readonly createdAt: Iso8601;
  readonly exhaustedAt: Iso8601 | null;
  readonly releasedAt: Iso8601 | null;
}

/** One charge line in the ledger. */
export interface BudgetLedgerEntry {
  readonly entryId: PrefixedId;
  readonly grantId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly kind: 'token_in' | 'token_out' | 'cost' | 'reserve' | 'release' | 'inherit';
  readonly amount: number;
  readonly reason: string;
  readonly at: Iso8601;
  readonly refId: PrefixedId | null;
}

/** Result of attempting a charge. */
export type ChargeResult =
  | { readonly ok: true; readonly remainingTokens: number; readonly remainingCost: number }
  | { readonly ok: false; readonly reason: 'token_exhausted' | 'cost_exhausted' | 'unknown_grant' | 'released' };

/** Platform-level budget ceilings. */
export interface BudgetCeilings {
  readonly maxRootTokenBudget: number;
  readonly maxRootCostBudget: number;
  readonly minParentReserveShare: number;
  readonly platformTokenCeiling: number;
}

/** Budget bookkeeping surfaced on the dashboard. */
export interface BudgetOverview {
  readonly activeGrants: number;
  readonly totalTokenBudget: number;
  readonly totalTokenSpent: number;
  readonly totalCostBudget: number;
  readonly totalCostSpent: number;
  readonly exhaustedGrants: number;
  readonly releasedGrants: number;
}
