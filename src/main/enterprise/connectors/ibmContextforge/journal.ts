/**
 * SelfImpulse Enterprise Agent Platform — Connector: IBM ContextForge
 * src/connectors/ibmContextforge/journal.ts
 *
 * Per-connector activity journal: call volumes, error rates, latency
 * histogram, top calling agents and MTTRepair. Journals feed the OTel
 * pipeline, the governed gateway's circuit breakers and SIEM summaries.
 */

/** One journaled activity entry. */
export interface IbmContextforgeActivityEntry {
  atMs: number;
  toolId: string;
  agentId: string;
  ok: boolean;
  latencyMs: number;
  /** Masked summary of the outcome (no payloads). */
  summary: string;
}

/** Rolling activity journal with analytics. */
export class IbmContextforgeJournal {
  private readonly entries: IbmContextforgeActivityEntry[] = [];
  private readonly capacity: number;

  constructor(capacity = 5_000) {
    this.capacity = capacity;
  }

  /** Record one activity. */
  record(entry: IbmContextforgeActivityEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
  }

  /** Total calls in window. */
  callCount(windowMs: number, nowMs = Date.now()): number {
    return this.entries.filter((e) => nowMs - e.atMs <= windowMs).length;
  }

  /** Error rate in window (0..1). */
  errorRate(windowMs: number, nowMs = Date.now()): number {
    const inWindow = this.entries.filter((e) => nowMs - e.atMs <= windowMs);
    if (inWindow.length === 0) return 0;
    return inWindow.filter((e) => !e.ok).length / inWindow.length;
  }

  /** Latency histogram: [p50, p95, p99] in ms. */
  latencyPercentiles(windowMs: number, nowMs = Date.now()): { p50: number; p95: number; p99: number } {
    const inWindow = this.entries.filter((e) => nowMs - e.atMs <= windowMs).map((e) => e.latencyMs).sort((a, b) => a - b);
    if (inWindow.length === 0) return { p50: 0, p95: 0, p99: 0 };
    const at = (q: number) => inWindow[Math.min(inWindow.length - 1, Math.floor(q * inWindow.length))];
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
  }

  /** Top calling agents by volume in window. */
  topAgents(windowMs: number, limit = 5, nowMs = Date.now()): Array<{ agentId: string; calls: number }> {
    const counts = new Map<string, number>();
    for (const entry of this.entries) {
      if (nowMs - entry.atMs <= windowMs) {
        counts.set(entry.agentId, (counts.get(entry.agentId) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([agentId, calls]) => ({ agentId, calls }))
      .sort((a, b) => b.calls - a.calls)
      .slice(0, limit);
  }

  /** Calls per tool in window (gateway routing analytics). */
  callsByTool(windowMs: number, nowMs = Date.now()): Readonly<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const entry of this.entries) {
      if (nowMs - entry.atMs <= windowMs) {
        counts[entry.toolId] = (counts[entry.toolId] ?? 0) + 1;
      }
    }
    return counts;
  }

  /** Mean time to repair: average gap between a failure and the next success on the same tool. */
  mttRepairMs(): number | null {
    const failures: Array<{ toolId: string; atMs: number }> = [];
    let totalGap = 0;
    let pairs = 0;
    for (const entry of this.entries) {
      if (!entry.ok) {
        failures.push({ toolId: entry.toolId, atMs: entry.atMs });
      } else {
        const matching = failures.findIndex((f) => f.toolId === entry.toolId);
        if (matching >= 0) {
          totalGap += entry.atMs - failures[matching].atMs;
          pairs += 1;
          failures.splice(matching, 1);
        }
      }
    }
    return pairs === 0 ? null : Math.round(totalGap / pairs);
  }

  /** Failure burst detection within a short window. */
  failureBurst(burstSize: number, windowMs: number, nowMs = Date.now()): boolean {
    const inWindow = this.entries.filter((e) => nowMs - e.atMs <= windowMs && !e.ok);
    return inWindow.length >= burstSize;
  }

  /** Export a SIEM summary record for this connector. */
  siemSummary(windowMs: number, nowMs = Date.now()): Record<string, unknown> {
    return {
      connector: 'ibmContextforge',
      windowMs,
      calls: this.callCount(windowMs, nowMs),
      errorRate: this.errorRate(windowMs, nowMs),
      latency: this.latencyPercentiles(windowMs, nowMs),
      topAgents: this.topAgents(windowMs, 3, nowMs),
      mttRepairMs: this.mttRepairMs(),
      burst: this.failureBurst(5, 60_000, nowMs),
    };
  }
}
