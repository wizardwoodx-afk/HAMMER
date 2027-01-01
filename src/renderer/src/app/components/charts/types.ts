"use client";

/* ============================================================================
   CHARTS — TYPES · THE DATA CONTRACT
   ----------------------------------------------------------------------------
   Every chart in the library speaks one data language. These are the nouns:
   points, series, categories, bands, slices, tasks, cells, candles and trees.
   Pure types — no runtime, no imports — so any module can depend on the
   vocabulary without dragging a single pixel of chart code along.
   ========================================================================= */

/* ——— cartesian ——— */

/** A single xy pair in data space. y is the measured value. */
export interface ChartPoint {
  x: number;
  y: number;
}

/** One drawable series. `kind` lets a mixed chart pick a renderer per series. */
export interface ChartSeries {
  id: string;
  label: string;
  points: ChartPoint[];
  kind?: "line" | "bar" | "area";
}

/** A labeled category with an optional comparison value (prior period, plan). */
export interface CategoryDatum {
  label: string;
  value: number;
  secondary?: number;
}

/** Bullet row: a qualitative scale (min–max), the measure, and the target marker. */
export interface BandDatum {
  label: string;
  min: number;
  max: number;
  value: number;
  /** where the target tick sits on the same scale; defaults to `max` */
  target?: number;
}

/** One donut slice. */
export interface PieDatum {
  label: string;
  value: number;
}

/** A bar on a numeric time axis — days, hours, whatever unit the caller owns. */
export interface GanttTask {
  id: string;
  name: string;
  start: number;
  end: number;
  /** explicit row index; tasks sharing a track share a row */
  track?: number;
  /** 0–1 completed */
  progress?: number;
  /** grouping label, rendered as a section header row */
  group?: string;
}

/** One heatmap cell: grid position plus an intensity value (typically 0–1). */
export interface HeatCell {
  row: number;
  col: number;
  value: number;
}

/** Price candle in index order — `time` is the caller's unit, no date library. */
export interface OHLC {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** A bubble-capable scatter point. `group` rides the token color wheel. */
export interface ScatterPoint {
  x: number;
  y: number;
  r?: number;
  group?: string;
}

/** A single radial measure — a gauge or progress dial reading. */
export interface RadialDatum {
  label: string;
  value: number;
  max?: number;
}

/** Hierarchical value; children split the parent. */
export interface TreeDatum {
  label: string;
  value: number;
  children?: TreeDatum[];
}

/* ——— geometry & scales ——— */

/** Plot-area inset in logical viewBox units. Left/bottom gutters host labels. */
export interface ChartMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** An inclusive [min, max] pair in data space. */
export type AxisDomain = [number, number];
