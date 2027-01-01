/**
 * SelfImpulse OS — model/budget
 *
 * The task budget's bookkeeping. Every real-model completion costs "cost
 * units" (an internal currency, deliberately NOT dollars: one unit roughly
 * covers 400 characters of model output); the sim persona engine is free
 * because it never touches a network. The ledger itself is a bounded,
 * in-memory ring: it must never grow without limit, and it must never be
 * the reason a task fails — recording is pure bookkeeping.
 *
 * Content-blind by construction: rows carry provider/model names, spaces,
 * task ids and unit counts only — never message content.
 */

import type { Space } from "@/main/os/kernel/space";
import type { CostLedger, CostLedgerRow } from "./types";

/** Hard cap on retained rows; oldest rows are dropped beyond it. */
const MAX_ROWS = 500;

/** Provider id of the deterministic persona engine (offline, free). */
const SIM_PROVIDER = "sim";

/** Output characters covered by one cost unit for real providers. */
const CHARS_PER_UNIT = 400;

/**
 * CostLedgerImpl — in-memory implementation of the CostLedger contract.
 *
 * Rows are kept in insertion order; `record` appends and evicts from the
 * front once the 500-row cap is reached, so `recent(limit)` always shows
 * the freshest spend. Aggregations (`totalFor`, `totalForTask`) are plain
 * filtered sums: the ledger is intentionally not a database — the agent
 * loop owns persistence, this owns the budget decision the loop reads.
 */
export class CostLedgerImpl implements CostLedger {
  private rows: CostLedgerRow[] = [];

  /** Append one usage row; evicts the oldest rows beyond the 500 cap. */
  record(row: CostLedgerRow): void {
    this.rows.push(row);
    if (this.rows.length > MAX_ROWS) {
      this.rows.splice(0, this.rows.length - MAX_ROWS);
    }
  }

  /** Total units spent inside one space (the wall means totals never mix). */
  totalFor(space: Space): number {
    let total = 0;
    for (const row of this.rows) {
      if (row.space === space) total += row.costUnits;
    }
    return total;
  }

  /** Total units spent on one task (rows without taskId never match). */
  totalForTask(taskId: string): number {
    let total = 0;
    for (const row of this.rows) {
      if (row.taskId === taskId) total += row.costUnits;
    }
    return total;
  }

  /**
   * The freshest rows, oldest-first, at most `limit` of them. A limit of
   * zero or less yields an empty list (never a slice with weird bounds).
   */
  recent(limit: number): readonly CostLedgerRow[] {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    return this.rows.slice(-Math.floor(limit));
  }

  /** Number of retained rows (observability; also used by tests). */
  size(): number {
    return this.rows.length;
  }

  /**
   * Estimate the cost units for one completion. Honest rules:
   *  - the sim persona engine costs 0 units (deterministic, offline);
   *  - every other provider costs ~1 unit per 400 characters of output,
   *    rounded up, with any non-zero output costing at least 1 unit;
   *  - zero output costs 0 units.
   * The chars input should count the whole response payload — text plus
   * serialised tool calls — so a tool-heavy turn is not free by accident.
   */
  static estimateCostUnits(provider: string, chars: number): number {
    if (provider.trim().toLowerCase() === SIM_PROVIDER) return 0;
    if (!Number.isFinite(chars) || chars <= 0) return 0;
    return Math.max(1, Math.ceil(chars / CHARS_PER_UNIT));
  }
}
