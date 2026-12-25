import { activityTrendRun } from './trends/activity-trend';
import { weeklyDigestRun } from './digests/weekly-digest';
import { interruptionNarratorRun } from './patterns/interruption-narrator';
import { scoreScribeRun } from './anomalies/score-scribe';
import { spoonsMetricRun } from './metrics/spoons-metric';
import { DISTILLERY_TRENDS_MODULES } from './trends/registry';
import { DISTILLERY_DIGESTS_MODULES } from './digests/registry';
import { DISTILLERY_PATTERNS_MODULES } from './patterns/registry';
import { DISTILLERY_ANOMALIES_MODULES } from './anomalies/registry';
import { DISTILLERY_METRICS_MODULES } from './metrics/registry';
import { distilleryTrendsDiagnostics } from './trends/registry';
import { distilleryDigestsDiagnostics } from './digests/registry';
import { distilleryPatternsDiagnostics } from './patterns/registry';
import { distilleryAnomaliesDiagnostics } from './anomalies/registry';
import { distilleryMetricsDiagnostics } from './metrics/registry';

export const DISTILLERY_VERSION = '8.0.0';

/** One observation any system can pour into the distillery. */
export interface Observation {
  readonly id: string;
  readonly at: number;
  readonly system: string;
  readonly subject: string;
  readonly magnitude: number;
  readonly note: string;
}

/** One composed insight. */
export interface InsightLine {
  readonly id: string;
  readonly at: number;
  readonly kind: 'trend' | 'digest' | 'pattern' | 'anomaly' | 'metric';
  readonly subject: string;
  readonly lines: readonly string[];
}

/** The facade the engine holds. */
export class DistilleryEngine {
  private readonly ledger: Observation[] = [];
  private readonly insights: InsightLine[] = [];
  private lastDigestAt = 0;

  /** Pour one observation into the ledger. */
  pour(observation: Observation): void {
    this.ledger.push(observation);
    if (this.ledger.length > 2000) this.ledger.shift();
  }

  /** Pour many observations at once (heartbeat batches). */
  pourBatch(observations: readonly Observation[]): number {
    for (const observation of observations) this.pour(observation);
    return observations.length;
  }

  /** Run one trend pass over a system's observations. */
  trend(system: string, at: number): InsightLine | null {
    const observations = this.ledger.filter((entry) => entry.system === system).slice(-12);
    if (observations.length < 3) return null;
    const report = activityTrendRun(
      { subject: system, observations: observations.map((entry) => entry.note + ' @' + String(entry.magnitude)), at },
      at,
    );
    const line: InsightLine = { id: 'trend-' + system + '-' + String(at), at, kind: 'trend', subject: system, lines: report.lines };
    this.insights.push(line);
    if (this.insights.length > 300) this.insights.shift();
    return line;
  }

  /** Compose the weekly digest from everything currently in the ledger. */
  weeklyDigest(at: number): InsightLine {
    const bySystem = new Map<string, number>();
    for (const entry of this.ledger) {
      bySystem.set(entry.system, (bySystem.get(entry.system) ?? 0) + 1);
    }
    const items = [...bySystem.entries()].map(([system, count]) => system + ': ' + String(count) + ' observation(s)');
    const report = weeklyDigestRun({ subject: 'weekly letter', observations: items, at }, at);
    const line: InsightLine = { id: 'digest-' + String(at), at, kind: 'digest', subject: 'weekly', lines: report.lines };
    this.insights.push(line);
    this.lastDigestAt = at;
    return line;
  }

  /** Narrate one pattern from the behavior and cadence ledgers. */
  narrate(subject: string, observations: readonly string[], at: number): InsightLine {
    const report = interruptionNarratorRun({ subject, observations, at }, at);
    const line: InsightLine = { id: 'pattern-' + subject + '-' + String(at), at, kind: 'pattern', subject, lines: report.lines };
    this.insights.push(line);
    return line;
  }

  /** Explain one anomaly in system terms. */
  explain(subject: string, observations: readonly string[], at: number): InsightLine {
    const report = scoreScribeRun({ subject, observations, at }, at);
    const line: InsightLine = { id: 'anomaly-' + subject + '-' + String(at), at, kind: 'anomaly', subject, lines: report.lines };
    this.insights.push(line);
    return line;
  }

  /** Define/re-state one metric with its canonical text. */
  metric(subject: string, observations: readonly string[], at: number): InsightLine {
    const report = spoonsMetricRun({ subject, observations, at }, at);
    const line: InsightLine = { id: 'metric-' + subject + '-' + String(at), at, kind: 'metric', subject, lines: report.lines };
    this.insights.push(line);
    return line;
  }

  /** Recent insights (bounded). */
  recent(limit: number): readonly InsightLine[] {
    return this.insights.slice(-limit);
  }

  /** Ledger size and systems covered. */
  coverage(): { observations: number; systems: number; lastDigestAt: number } {
    const systems = new Set(this.ledger.map((entry) => entry.system));
    return { observations: this.ledger.length, systems: systems.size, lastDigestAt: this.lastDigestAt };
  }

  /** Diagnostics. */
  diagnostics(): { version: string; modules: number; insights: number; ready: boolean } {
    const diagSources = [distilleryTrendsDiagnostics, distilleryDigestsDiagnostics, distilleryPatternsDiagnostics, distilleryAnomaliesDiagnostics, distilleryMetricsDiagnostics];
    const ready = diagSources.every((source) => source().every((entry) => entry.ready));
    const modules = DISTILLERY_TRENDS_MODULES.length + DISTILLERY_DIGESTS_MODULES.length + DISTILLERY_PATTERNS_MODULES.length + DISTILLERY_ANOMALIES_MODULES.length + DISTILLERY_METRICS_MODULES.length;
    return { version: DISTILLERY_VERSION, modules, insights: this.insights.length, ready };
  }
}
