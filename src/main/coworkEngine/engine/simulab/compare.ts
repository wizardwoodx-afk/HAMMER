// Run and batch comparison. Deltas use each metric's declared reduction stat;
// regime detection compares windowed means of the second artifact against the
// pooled variability of both series; Welch's test reports per-metric evidence.
// The report is a value — nothing here persists or emits anything.

import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { fin, formatNumber, formatP, stddev, summaryValue, welchTTest } from './stats';
import type {
  ComparisonReport, MetricDeltaRow, MetricPoint, MetricStat, MetricSummary,
  RegimeDetection, RegimeShift, RunOutcome
} from './types';

export interface CompareArtifact {
  readonly kind: 'run' | 'batch';
  readonly label: string;
  readonly summaries: Readonly<Record<string, MetricSummary>>;
  readonly series: Readonly<Record<string, readonly MetricPoint[]>>;
}

export function artifactFromOutcome(
  kind: 'run' | 'batch', label: string, outcome: RunOutcome
): CompareArtifact {
  return { kind, label, summaries: outcome.metrics, series: outcome.series };
}

export interface CompareOptions {
  readonly metrics?: readonly string[];
  readonly window?: number;
  readonly shiftThreshold?: number;
  readonly renderMarkdown?: boolean;
}

export function compareArtifacts(a: CompareArtifact, b: CompareArtifact, options: CompareOptions = {}): Result<ComparisonReport, import('./montecarlo').SimFailure> {
  const shared = [...new Set(Object.keys(a.summaries))].filter((id) => id in b.summaries).sort();
  const requested = options.metrics !== undefined && options.metrics.length > 0
    ? options.metrics.filter((id) => shared.includes(id))
    : shared;
  if (requested.length === 0) {
    return err({ code: 'sim.invalid_request', message: 'artifacts share no metrics' });
  }
  const windowSize = Math.max(2, Math.min(500, Math.floor(options.window ?? 25)));
  const threshold = Number.isFinite(options.shiftThreshold) && (options.shiftThreshold ?? 0) > 0
    ? options.shiftThreshold as number
    : 1.0;

  const deltas: MetricDeltaRow[] = requested.map((metricId) => {
    const left = a.summaries[metricId];
    const right = b.summaries[metricId];
    const stat: MetricStat = left.stat ?? right.stat ?? 'mean';
    const aMean = summaryValue(left, stat);
    const bMean = summaryValue(right, stat);
    const delta = bMean - aMean;
    const relative = Math.abs(aMean) > 1e-12 ? delta / Math.abs(aMean) : null;
    const flat = Math.abs(relative ?? 0) < 0.005 || Math.abs(delta) < 1e-12;
    return {
      metric: metricId, stat, aMean: fin(aMean), bMean: fin(bMean), delta: fin(delta),
      relDelta: relative === null ? null : fin(relative),
      direction: flat ? 'flat' : delta > 0 ? 'up' : 'down'
    };
  });

  const regime: RegimeDetection[] = [];
  for (const metricId of requested) {
    const seriesA = a.series[metricId] ?? [];
    const seriesB = b.series[metricId] ?? [];
    if (seriesB.length < windowSize * 2) continue;
    const valuesA = seriesA.map((point) => point.value);
    const valuesB = seriesB.map((point) => point.value);
    const pooled = stddev([...valuesA, ...valuesB]);
    const windows: { readonly fromTick: number; readonly mean: number }[] = [];
    for (let start = 0; start + windowSize <= valuesB.length; start += windowSize) {
      let total = 0;
      for (let i = start; i < start + windowSize; i++) total += valuesB[i];
      windows.push({ fromTick: seriesB[start].tick, mean: fin(total / windowSize) });
    }
    const shifts: RegimeShift[] = [];
    for (let i = 1; i < windows.length; i++) {
      const jump = Math.abs(windows[i].mean - windows[i - 1].mean);
      if (pooled > 0 && jump > threshold * pooled) {
        shifts.push({
          windowIndex: i, atTick: windows[i].fromTick,
          fromMean: fin(windows[i - 1].mean), toMean: fin(windows[i].mean),
          magnitude: fin(windows[i].mean - windows[i - 1].mean)
        });
      }
    }
    const welch = welchTTest(valuesA, valuesB);
    regime.push({
      metric: metricId, windowSize, threshold,
      windowMeans: windows.map((window) => window.mean), shifts,
      welch: welch === null ? null : { t: welch.t, df: welch.df, pValue: welch.pValue }
    });
  }

  const verdict = buildVerdict(a, b, deltas, regime);
  return ok({
    kind: a.kind === 'run' && b.kind === 'run' ? 'run-run' : a.kind === 'batch' && b.kind === 'batch' ? 'batch-batch' : 'run-batch',
    aLabel: a.label, bLabel: b.label, deltas, regime, verdict,
    markdown: options.renderMarkdown === false ? null : renderMarkdown(a, b, deltas, regime, verdict)
  });
}

function buildVerdict(
  a: CompareArtifact, b: CompareArtifact, deltas: readonly MetricDeltaRow[], regime: readonly RegimeDetection[]
): string {
  const moved = deltas.filter((row) => row.direction !== 'flat');
  const top = [...moved].sort((x, y) => Math.abs(y.relDelta ?? 0) - Math.abs(x.relDelta ?? 0))[0];
  const shiftCount = regime.reduce((acc, entry) => acc + entry.shifts.length, 0);
  const significant = regime.filter((entry) => entry.welch !== null && entry.welch.pValue < 0.05).length;
  const parts: string[] = [];
  if (top !== undefined) {
    const relative = top.relDelta !== null ? ` (${(top.relDelta * 100).toFixed(1)}%)` : '';
    parts.push(`${top.metric} ${top.direction} ${formatNumber(Math.abs(top.delta))}${relative}`);
  } else {
    parts.push('no metric moved beyond the flat band');
  }
  parts.push(`${moved.length}/${deltas.length} metrics changed`);
  if (shiftCount > 0) parts.push(`${shiftCount} regime shift(s)`);
  if (significant > 0) parts.push(`${significant} metric(s) differ significantly (Welch p<0.05)`);
  return `${a.label} -> ${b.label}: ${parts.join('; ')}`;
}

const MAX_MARKDOWN_CHARS = 4_000;

function renderMarkdown(
  a: CompareArtifact, b: CompareArtifact, deltas: readonly MetricDeltaRow[],
  regime: readonly RegimeDetection[], verdict: string
): string {
  const lines: string[] = [
    `## Compare: ${a.label} -> ${b.label}`,
    '', `_${verdict}_`, '',
    '| metric | stat | a | b | delta | rel | dir |',
    '|---|---|---:|---:|---:|---:|---|'
  ];
  for (const row of deltas) {
    const relative = row.relDelta === null ? '-' : `${(row.relDelta * 100).toFixed(1)}%`;
    lines.push(`| ${row.metric} | ${row.stat} | ${formatNumber(row.aMean)} | ${formatNumber(row.bMean)} | ${formatNumber(row.delta)} | ${relative} | ${row.direction} |`);
  }
  const withShifts = regime.filter((entry) => entry.shifts.length > 0);
  if (withShifts.length > 0) {
    lines.push('', '### Regime shifts');
    for (const entry of withShifts) {
      for (const shift of entry.shifts) {
        lines.push(`- **${entry.metric}** @ tick ${shift.atTick}: ${formatNumber(shift.fromMean)} -> ${formatNumber(shift.toMean)} (window ${entry.windowSize})`);
      }
    }
  }
  const tested = regime.filter((entry) => entry.welch !== null);
  if (tested.length > 0) {
    lines.push('', '### Welch tests');
    for (const entry of tested) {
      const welch = entry.welch!;
      lines.push(`- **${entry.metric}**: t=${welch.t.toFixed(3)}, df=${welch.df.toFixed(1)}, p=${formatP(welch.pValue)}`);
    }
  }
  const text = lines.join('\n');
  return text.length <= MAX_MARKDOWN_CHARS
    ? text
    : `${text.slice(0, MAX_MARKDOWN_CHARS)}\n\n(truncated at ${MAX_MARKDOWN_CHARS} chars)`;
}

export function meanSeries(points: readonly MetricPoint[]): number {
  return points.length > 0 ? fin(points.reduce((acc, point) => acc + point.value, 0) / points.length) : 0;
}
