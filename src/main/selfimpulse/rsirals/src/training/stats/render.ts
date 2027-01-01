/**
 * Stats rendering: dataset statistics as aligned text tables (CLI output)
 * and as a deterministic JSON document. Pure string formatting, no IO —
 * the pipeline/CLI own the writes.
 */
import { DATASET_CATEGORIES } from '../schema.js';
import type { DatasetStats } from './compute.js';

/** Render one aligned text table from header + rows. */
export function renderTable(headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]?.length ?? 0)));
  const line = (cells: readonly string[]): string =>
    cells.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd();
  const out = [line(headers), widths.map((w) => '-'.repeat(w)).join('  ')];
  for (const row of rows) out.push(line(row));
  return out.join('\n');
}

/** Simple labeled bar for histograms (each block = `perBlock` records). */
export function bar(count: number, maxCount: number, width = 24): string {
  if (maxCount <= 0) return '';
  const blocks = Math.round((count / maxCount) * width);
  return '█'.repeat(blocks) + '░'.repeat(width - blocks);
}

/** Render the full stats report as text. */
export function renderStatsText(stats: DatasetStats): string {
  const sections: string[] = [];
  const total = stats.totalRecords;

  sections.push(`RSIRALS training dataset — ${total} records, ${stats.pairs.total} preference pairs\n`);

  sections.push('Category distribution');
  sections.push(
    renderTable(
      ['category', 'records', 'share'],
      DATASET_CATEGORIES.map((c) => {
        const count = stats.byCategory[c] ?? 0;
        return [c, String(count), `${total === 0 ? 0 : Math.round((count / total) * 100)}%`];
      }),
    ),
  );

  sections.push('\nMode distribution');
  sections.push(
    renderTable(
      ['mode', 'records', 'share'],
      (['personal', 'enterprise', 'both'] as const).map((m) => {
        const count = stats.byMode[m] ?? 0;
        return [m, String(count), `${total === 0 ? 0 : Math.round((count / total) * 100)}%`];
      }),
    ),
  );

  sections.push('\nDifficulty histogram');
  const maxDiff = Math.max(1, ...Object.values(stats.byDifficulty));
  sections.push(
    renderTable(
      ['difficulty', 'records', 'distribution'],
      ([1, 2, 3, 4, 5] as const).map((d) => [
        `d${d}`,
        String(stats.byDifficulty[d] ?? 0),
        bar(stats.byDifficulty[d] ?? 0, maxDiff),
      ]),
    ),
  );

  sections.push('\nToken estimates (core heuristic tokenizer)');
  sections.push(
    renderTable(
      ['side', 'total', 'mean', 'median', 'p90', 'max'],
      [
        ['prompt', String(stats.tokens.prompt.total), String(stats.tokens.prompt.mean), String(stats.tokens.prompt.median), String(stats.tokens.prompt.p90), String(stats.tokens.prompt.max)],
        ['completion', String(stats.tokens.completion.total), String(stats.tokens.completion.mean), String(stats.tokens.completion.median), String(stats.tokens.completion.p90), String(stats.tokens.completion.max)],
      ],
    ),
  );

  sections.push('\nRubric coverage matrix (per category)');
  sections.push(
    renderTable(
      ['category', 'refusal', 'escalation', 'avg mustInclude', 'tool calls'],
      DATASET_CATEGORIES.map((c) => {
        const cov = stats.rubricCoverage[c];
        return cov
          ? [c, `${cov.refusalRate * 100}%`, `${cov.escalationRate * 100}%`, String(cov.avgMustInclude), `${cov.toolCallRate * 100}%`]
          : [c, '-', '-', '-', '-'];
      }),
    ),
  );

  sections.push('\nDiversity metrics (per category)');
  sections.push(
    renderTable(
      ['category', 'unique n-gram ratio', 'template entropy (bits)', 'templates'],
      DATASET_CATEGORIES.map((c) => {
        const div = stats.diversity[c];
        return div ? [c, String(div.uniqueNgramRatio), String(div.templateEntropyBits), String(div.uniqueTemplates)] : [c, '-', '-', '-'];
      }),
    ),
  );

  sections.push('\nQuality-check pass rates');
  sections.push(
    renderTable(
      ['check', 'records', 'pass rate', 'warn rate'],
      Object.keys(stats.qualityCheckRates)
        .sort()
        .map((name) => {
          const rate = stats.qualityCheckRates[name]!;
          return [name, String(rate.count), `${Math.round(rate.passRate * 100)}%`, `${Math.round(rate.warnRate * 100)}%`];
        }),
    ),
  );
  return sections.join('\n') + '\n';
}

/** Stats as a plain JSON-serializable object (deterministic serialization upstream). */
export function statsToJson(stats: DatasetStats): Record<string, unknown> {
  // The stats tree contains only JSON scalars; the cast documents the
  // interface→index-signature boundary without a runtime copy.
  return stats as unknown as Record<string, unknown>;
}
