/**
 * @cowork/engine — dataplane: chart specification compiler.
 *
 * Turns a frame plus a small declarative request into a renderer-agnostic
 * {@link ChartSpec}. It never touches a rendering library or the DOM; it only
 * computes points, axes and warnings. Point counts are capped by the supplied
 * limits so a large frame cannot produce an unbounded chart spec.
 */

import type { CellValue, ChartAxis, ChartKind, ChartSeries, ChartSpec, DataplaneLimits } from "./types";
import { DEFAULT_DATAPLANE_LIMITS } from "./types";
import { renderCellToString } from "./frame";
import type { DataFrame } from "./frame";
import { dataError, DATA_ERROR_CODES } from "./errors";

/** A fixed, accessible categorical palette. */
export const CHART_PALETTE: readonly string[] = Object.freeze([
  "#4f6bed",
  "#e06c4f",
  "#2f9e77",
  "#ad6fd1",
  "#d4a12a",
  "#3185a8",
  "#c0527e",
  "#6b7f3a",
]);

/** A chart compilation request. */
export interface ChartRequest {
  readonly kind: ChartKind;
  readonly x?: string;
  readonly y?: readonly string[];
  readonly title?: string;
  readonly maxPoints?: number;
}

function axis(label: string, scale: ChartAxis["scale"]): ChartAxis {
  return { label, scale };
}

function point(value: CellValue): readonly CellValue[] {
  return [value];
}

/** Compile a frame into a chart specification. */
export function buildChart(
  frame: DataFrame,
  request: ChartRequest,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): ChartSpec {
  const warnings: string[] = [];
  const maxPoints = Math.min(request.maxPoints ?? limits.topK * 8, limits.maxRows);
  const xName = request.x;
  const yNames = request.y ?? [];

  if (xName !== undefined && !frame.hasColumn(xName)) {
    throw dataError(DATA_ERROR_CODES.notFound, `unknown chart column '${xName}'`);
  }
  for (const name of yNames) {
    if (!frame.hasColumn(name)) {
      throw dataError(DATA_ERROR_CODES.notFound, `unknown chart column '${name}'`);
    }
  }

  const series: ChartSeries[] = [];
  let xAxis: ChartAxis | undefined;
  let yAxis: ChartAxis | undefined;
  const xCol = xName;

  if (xCol !== undefined) {
    const xKind = frame.kindOf(xCol) ?? "string";
    xAxis = axis(xCol, xKind === "number" || xKind === "datetime" ? "linear" : "category");
    if (yNames.length === 0) {
      const labels = frame.column(xCol)?.toArray().slice(0, maxPoints) ?? [];
      series.push({
        name: xCol,
        color: CHART_PALETTE[0] ?? "#4f6bed",
        points: labels.map(point),
        layout: "value",
      });
    }
  }

  yNames.forEach((name, index) => {
    const kind = frame.kindOf(name) ?? "string";
    yAxis = axis(name, kind === "number" ? "linear" : kind === "datetime" ? "time" : "category");
    const values = frame.column(name)?.toArray().slice(0, maxPoints) ?? [];
    series.push({
      name,
      color: CHART_PALETTE[index % CHART_PALETTE.length] ?? "#4f6bed",
      points:
        xCol === undefined
          ? values.map(point)
          : values.map((value, i) => [labelsOf(frame, xCol, i), value]),
      layout: xCol === undefined ? "value" : "xy",
    });
  });

  if (frame.rowCount > maxPoints) {
    warnings.push(`chart truncated to ${String(maxPoints)} of ${String(frame.rowCount)} rows`);
  }
  if (series.length === 0) {
    warnings.push("no series produced — supply an x or y column");
  }

  return {
    kind: request.kind,
    title: request.title ?? `${request.kind} chart`,
    axes: { x: xAxis, y: yAxis },
    series,
    palette: [...CHART_PALETTE],
    warnings,
  };
}

function labelsOf(frame: DataFrame, xName: string, index: number): CellValue {
  const value = frame.at(index, xName);
  return typeof value === "number" ? value : renderCellToString(value);
}
