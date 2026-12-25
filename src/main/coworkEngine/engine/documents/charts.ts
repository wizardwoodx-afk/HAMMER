// ============================================================================
// DOCUMENT PIPELINE — chart-spec generation (portable JSON specifications)
// ----------------------------------------------------------------------------
// Turns data bindings and GFM tables into transportable chart specifications:
// plain JSON objects the frontend chart layer can render directly. The
// compiler embeds these specs into
// compiled documents as ```chart fenced blocks (JSON + a text fallback table
// so the document degrades gracefully outside the renderer).
//
// Palette discipline (WHY): warm natural tones only — no neon, WCAG-conscious
// contrast against white, and adjacent colors distinguishable for the first
// six series where most documents live.
// ============================================================================

import { z } from 'zod';
import { domainError, err, ok, type Result } from './types';
import type { TableBlock } from './markdown';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ChartType = 'bar' | 'line' | 'pie' | 'area' | 'radar' | 'scatter';

export interface ChartDataset {
  readonly label: string;
  readonly values: ReadonlyArray<number>;
}

export interface ChartOptions {
  readonly yLabel?: string;
  readonly xLabel?: string;
  readonly stacked?: boolean;
  readonly showLegend: boolean;
  /** Series colors, indexed by dataset order (full palette, not per-series). */
  readonly palette: ReadonlyArray<string>;
  /** Line smoothness 0-1 (line/area/radar only). */
  readonly tension?: number;
}

export interface ChartSpec {
  readonly type: ChartType;
  readonly title: string;
  readonly data: {
    readonly labels: ReadonlyArray<string>;
    readonly datasets: ReadonlyArray<ChartDataset>;
  };
  readonly options: ChartOptions;
}

// ---------------------------------------------------------------------------
// Palette (10 accessible warm-natural colors, no neon)
// ---------------------------------------------------------------------------

export const CHART_PALETTE: ReadonlyArray<string> = [
  '#8C6A4A', // walnut brown
  '#C2703D', // terracotta
  '#B7A05A', // ochre gold
  '#6E7F5C', // sage green
  '#4F6D7A', // muted slate (counterpoint for contrast)
  '#8A5A83', // plum
  '#A9553E', // rust red
  '#3F5E5A', // deep moss
  '#C48A66', // clay
  '#6B5B73', // mauve gray
] as const;

// ---------------------------------------------------------------------------
// Shared construction helpers
// ---------------------------------------------------------------------------

const MAX_TITLE = 200;
const MAX_LABEL = 120;
const MAX_CATEGORIES = 200;
const MAX_DATASETS = 12;

/**
 * Labels and titles are embedded into fenced markdown blocks; backticks and
 * pipe characters would break the fence or the fallback table, so they are
 * stripped at construction time.
 */
function sanitizeLabel(label: string, max: number): string {
  return label.replace(/[`|]/g, '').trim().slice(0, max);
}

function baseOptions(showLegend: boolean): ChartOptions {
  return { showLegend, palette: [...CHART_PALETTE] };
}

function checkShape(input: {
  title: string;
  categories: ReadonlyArray<string>;
  series: ReadonlyArray<{ label: string; values: ReadonlyArray<number> }>;
}): Result<{ title: string; labels: string[]; datasets: ChartDataset[] }> {
  if (input.title.trim().length === 0) {
    return err(domainError('INVALID_INPUT', 'chart title must not be empty'));
  }
  if (input.categories.length === 0) {
    return err(domainError('INVALID_INPUT', 'chart needs at least one category label'));
  }
  if (input.categories.length > MAX_CATEGORIES) {
    return err(
      domainError('INVALID_INPUT', `chart supports at most ${MAX_CATEGORIES} categories`, {
        details: { categories: input.categories.length },
      }),
    );
  }
  if (input.series.length === 0 || input.series.length > MAX_DATASETS) {
    return err(
      domainError('INVALID_INPUT', `chart supports 1-${MAX_DATASETS} series (got ${input.series.length})`),
    );
  }
  for (const series of input.series) {
    if (series.values.length !== input.categories.length) {
      return err(
        domainError('INVALID_INPUT', `series '${series.label}' has ${series.values.length} values but there are ${input.categories.length} categories`),
      );
    }
    if (!series.values.every((value) => Number.isFinite(value))) {
      return err(domainError('INVALID_INPUT', `series '${series.label}' contains a non-finite value`));
    }
  }
  return ok({
    title: sanitizeLabel(input.title, MAX_TITLE),
    labels: input.categories.map((category) => sanitizeLabel(category, MAX_LABEL)),
    datasets: input.series.map((series) => ({
      label: sanitizeLabel(series.label, MAX_LABEL),
      values: [...series.values],
    })),
  });
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

/** Vertical bar chart: one dataset per series, one label per category. */
export function barChart(input: {
  title: string;
  categories: ReadonlyArray<string>;
  series: ReadonlyArray<{ label: string; values: ReadonlyArray<number> }>;
  yLabel?: string;
  xLabel?: string;
  stacked?: boolean;
}): Result<ChartSpec> {
  const shape = checkShape(input);
  if (!shape.ok) return shape;
  return ok({
    type: 'bar',
    title: shape.value.title,
    data: { labels: shape.value.labels, datasets: shape.value.datasets },
    options: {
      ...baseOptions(shape.value.datasets.length > 1),
      ...(input.stacked !== undefined ? { stacked: input.stacked } : {}),
      ...(input.yLabel !== undefined ? { yLabel: sanitizeLabel(input.yLabel, MAX_LABEL) } : {}),
      ...(input.xLabel !== undefined ? { xLabel: sanitizeLabel(input.xLabel, MAX_LABEL) } : {}),
    },
  });
}

/** Line chart; `fill: true` produces the area variant, `tension` smooths. */
export function lineChart(input: {
  title: string;
  categories: ReadonlyArray<string>;
  series: ReadonlyArray<{ label: string; values: ReadonlyArray<number> }>;
  yLabel?: string;
  xLabel?: string;
  tension?: number;
  fill?: boolean;
}): Result<ChartSpec> {
  const shape = checkShape(input);
  if (!shape.ok) return shape;
  const tension =
    input.tension !== undefined ? Math.max(0, Math.min(1, input.tension)) : undefined;
  return ok({
    type: input.fill === true ? 'area' : 'line',
    title: shape.value.title,
    data: { labels: shape.value.labels, datasets: shape.value.datasets },
    options: {
      ...baseOptions(shape.value.datasets.length > 1),
      ...(tension !== undefined ? { tension } : {}),
      ...(input.yLabel !== undefined ? { yLabel: sanitizeLabel(input.yLabel, MAX_LABEL) } : {}),
      ...(input.xLabel !== undefined ? { xLabel: sanitizeLabel(input.xLabel, MAX_LABEL) } : {}),
    },
  });
}

/** Pie chart: exactly one value series; labels come from `labels`. */
export function pieChart(input: {
  title: string;
  labels: ReadonlyArray<string>;
  values: ReadonlyArray<number>;
}): Result<ChartSpec> {
  const shape = checkShape({
    title: input.title,
    categories: input.labels,
    series: [{ label: input.title, values: input.values }],
  });
  if (!shape.ok) return shape;
  return ok({
    type: 'pie',
    title: shape.value.title,
    data: {
      labels: shape.value.labels,
      datasets: [{ label: 'Share', values: shape.value.datasets[0]?.values ?? [] }],
    },
    options: baseOptions(true),
  });
}

/** Radar chart: `axes` are the spoke labels; each series is one polygon. */
export function radarChart(input: {
  title: string;
  axes: ReadonlyArray<string>;
  series: ReadonlyArray<{ label: string; values: ReadonlyArray<number> }>;
}): Result<ChartSpec> {
  const shape = checkShape({ title: input.title, categories: input.axes, series: input.series });
  if (!shape.ok) return shape;
  return ok({
    type: 'radar',
    title: shape.value.title,
    data: { labels: shape.value.labels, datasets: shape.value.datasets },
    options: { ...baseOptions(true), tension: 0.1 },
  });
}

/**
 * Scatter chart: each point becomes one dataset carrying its [x, y] pair.
 * (The shared ChartSpec dataset shape is {label, values: number[]}; encoding
 * each point as a two-value series keeps one transport type for every chart
 * kind — the frontend reads values[0]/values[1] as x/y for scatter.)
 */
export function scatterChart(input: {
  title: string;
  points: ReadonlyArray<{ x: number; y: number; label?: string }>;
  xLabel?: string;
  yLabel?: string;
}): Result<ChartSpec> {
  if (input.title.trim().length === 0) {
    return err(domainError('INVALID_INPUT', 'chart title must not be empty'));
  }
  if (input.points.length === 0) {
    return err(domainError('INVALID_INPUT', 'scatter chart needs at least one point'));
  }
  if (input.points.length > MAX_CATEGORIES) {
    return err(
      domainError('INVALID_INPUT', `scatter chart supports at most ${MAX_CATEGORIES} points`),
    );
  }
  for (let p = 0; p < input.points.length; p += 1) {
    const point = input.points[p];
    if (point === undefined || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return err(domainError('INVALID_INPUT', `scatter point ${p + 1} has non-finite coordinates`));
    }
  }
  const datasets: ChartDataset[] = input.points.map((point, index) => ({
    label: sanitizeLabel(point.label ?? `Point ${index + 1}`, MAX_LABEL),
    values: [point.x, point.y],
  }));
  return ok({
    type: 'scatter',
    title: sanitizeLabel(input.title, MAX_TITLE),
    data: { labels: [], datasets },
    options: {
      ...baseOptions(false),
      ...(input.xLabel !== undefined ? { xLabel: sanitizeLabel(input.xLabel, MAX_LABEL) } : {}),
      ...(input.yLabel !== undefined ? { yLabel: sanitizeLabel(input.yLabel, MAX_LABEL) } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Table → chart
// ---------------------------------------------------------------------------

const TABLE_CHART_TYPES: ReadonlyArray<ChartType> = ['bar', 'line', 'pie', 'area', 'radar'];

/** Coerce one table cell to a number, or fail with its coordinate. */
function coerceCellNumber(text: string, rowLabel: string, column: string): Result<number> {
  const cleaned = text.replace(/[$,\s%]/g, '');
  const value = Number(cleaned);
  if (cleaned === '' || !Number.isFinite(value)) {
    return err(
      domainError('INVALID_INPUT', `chart value for '${rowLabel}' in column '${column}' is not numeric ('${text}')`),
    );
  }
  return ok(value);
}

/**
 * Lift a GFM table into a chart: the first column supplies the category
 * labels, each named value column becomes one series. Dollar amounts,
 * thousands separators and % signs are tolerated in cells.
 */
export function fromTable(
  table: TableBlock,
  opts: {
    title: string;
    type: ChartType;
    valueColumns: ReadonlyArray<string>;
  },
): Result<ChartSpec> {
  if (!TABLE_CHART_TYPES.includes(opts.type)) {
    return err(
      domainError('INVALID_INPUT', `fromTable supports types ${TABLE_CHART_TYPES.join(', ')} (got '${opts.type}')`),
    );
  }
  if (table.headers.length < 2) {
    return err(domainError('INVALID_INPUT', 'table needs a label column plus at least one value column'));
  }
  if (opts.valueColumns.length === 0) {
    return err(domainError('INVALID_INPUT', 'valueColumns must name at least one column'));
  }
  if (opts.type === 'pie' && opts.valueColumns.length > 1) {
    return err(domainError('INVALID_INPUT', 'pie charts support exactly one value column'));
  }
  if (table.rows.length === 0) {
    return err(domainError('INVALID_INPUT', 'table has no data rows to chart'));
  }

  const missing = opts.valueColumns.filter((column) => !table.headers.includes(column));
  if (missing.length > 0) {
    return err(
      domainError('DOCUMENT_DATA_INVALID', `value column(s) not found in table: ${missing.join(', ')}`, {
        details: { missing: missing.join(', '), headers: table.headers.join(', ') },
      }),
    );
  }

  const categories = table.rows.map((row) => row[0] ?? '');
  const series: Array<{ label: string; values: number[] }> = [];
  for (const column of opts.valueColumns) {
    const columnIndex = table.headers.indexOf(column);
    if (columnIndex < 0) continue; // already rejected in the `missing` check
    const values: number[] = [];
    for (const row of table.rows) {
      const cell = row[columnIndex] ?? '';
      const coerced = coerceCellNumber(cell, row[0] ?? '(row)', column);
      if (!coerced.ok) return coerced;
      values.push(coerced.value);
    }
    series.push({ label: column, values });
  }

  const chartInput = {
    title: opts.title,
    categories,
    series,
  };
  switch (opts.type) {
    case 'pie':
      return pieChart({ title: opts.title, labels: categories, values: series[0]?.values ?? [] });
    case 'radar':
      return radarChart({ title: opts.title, axes: categories, series });
    case 'line':
      return lineChart({ title: opts.title, categories, series });
    case 'area':
      return lineChart({ title: opts.title, categories, series, fill: true });
    default:
      return barChart(chartInput);
  }
}

// ---------------------------------------------------------------------------
// Validation (zod — external inputs enter the pipeline through here)
// ---------------------------------------------------------------------------

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected a #rrggbb hex color');

const chartSpecSchema = z
  .object({
    type: z.enum(['bar', 'line', 'pie', 'area', 'radar', 'scatter']),
    title: z.string().min(1).max(MAX_TITLE),
    data: z.object({
      labels: z.array(z.string().max(MAX_LABEL)).max(MAX_CATEGORIES),
      datasets: z
        .array(
          z.object({
            label: z.string().max(MAX_LABEL),
            values: z.array(z.number().finite()).max(2_000),
          }),
        )
        .min(1)
        .max(MAX_DATASETS * 40),
    }),
    options: z.object({
      yLabel: z.string().max(MAX_LABEL).optional(),
      xLabel: z.string().max(MAX_LABEL).optional(),
      stacked: z.boolean().optional(),
      showLegend: z.boolean(),
      palette: z.array(hexColor).min(1).max(20),
      tension: z.number().min(0).max(1).optional(),
    }),
  })
  .strict(); // strict: a typo'd key must fail loudly, not render half a chart

/** Validate an untrusted chart spec (API payloads, LLM output) into a ChartSpec. */
export function validateSpec(spec: unknown): Result<ChartSpec> {
  const parsed = chartSpecSchema.safeParse(spec);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first !== undefined ? first.path.join('.') : '';
    return err(
      domainError('INVALID_INPUT', `invalid chart spec: ${first?.message ?? 'unknown error'}`, {
        details: { path: path.length > 0 ? path : '(root)' },
      }),
    );
  }
  return ok(parsed.data as ChartSpec);
}

// ---------------------------------------------------------------------------
// Markdown embedding
// ---------------------------------------------------------------------------

function formatCellNumber(value: number): string {
  // Chart values are data-precise; keep up to 4 decimals, trim zeros.
  return String(Math.round(value * 10_000) / 10_000);
}

/**
 * Render a chart spec as a ```chart fenced block (machine-readable JSON for
 * the frontend) followed by a plain-text fallback table so the document still
 * communicates outside the chart renderer.
 */
export function specToMarkdownBlock(spec: ChartSpec): string {
  const json = JSON.stringify(spec).replace(/```/g, "'`'");

  const lines: string[] = ['```chart', json, '```', ''];

  if (spec.type === 'scatter') {
    lines.push('| Point | X | Y |', '| --- | ---: | ---: |');
    for (const dataset of spec.data.datasets) {
      const x = dataset.values[0];
      const y = dataset.values[1];
      lines.push(`| ${dataset.label} | ${x !== undefined ? formatCellNumber(x) : ''} | ${y !== undefined ? formatCellNumber(y) : ''} |`);
    }
    return lines.join('\n');
  }

  const header = ['Category', ...spec.data.datasets.map((dataset) => dataset.label)];
  const aligns = spec.type === 'pie' ? ['---', '---:'] : ['---', ...spec.data.datasets.map(() => '---:')];
  lines.push(`| ${header.join(' | ')} |`, `| ${aligns.join(' | ')} |`);
  spec.data.labels.forEach((label, index) => {
    const cells = spec.data.datasets.map((dataset) => {
      const value = dataset.values[index];
      return value === undefined ? '—' : formatCellNumber(value);
    });
    lines.push(`| ${[label, ...cells].join(' | ')} |`);
  });
  return lines.join('\n');
}
