"use client";

import type { AxisDomain, ChartPoint } from "./types";

/* ============================================================================
   CHARTS — SCALES · PURE NUMBER & PATH SENSE
   ----------------------------------------------------------------------------
   The math every chart shares, with zero React and zero DOM: linear and band
   scales, a 1/2/5×10ⁿ nice-tick stepper, Catmull-Rom smoothing, path builders
   for lines, areas, bars and annular sectors, a histogram bucketizer, and the
   compact number voice (1.2K, 3.4M) every axis speaks. Pure functions all the
   way down — trivial to reason about, trivial to reuse.
   ========================================================================= */

/* ——— number sense ——— */

/** Clamp v into [min, max]. */
export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Normalize v from `domain` into 0..1. A flat domain maps everything to 0. */
export function normalize(v: number, domain: AxisDomain): number {
  const [d0, d1] = domain;
  const span = d1 - d0;
  if (span === 0) return 0;
  return (v - d0) / span;
}

/** Min/max of a list. Empty lists return [0, 1] so scales never explode. */
export function extent(numbers: number[]): [number, number] {
  if (numbers.length === 0) return [0, 1];
  let min = numbers[0];
  let max = numbers[0];
  for (const n of numbers) {
    if (n < min) min = n;
    if (n > max) max = n;
  }
  return [min, max];
}

/** Drop the trailing ".0" so "1.0K" reads "1K" — the compact voice stays calm. */
function trimDecimal(v: number): string {
  const s = v.toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

/** The compact number voice: 940 → "940", 1204 → "1.2K", 3.41e6 → "3.4M". */
export function formatCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${trimDecimal(n / 1e9)}B`;
  if (abs >= 1e6) return `${trimDecimal(n / 1e6)}M`;
  if (abs >= 1e3) return `${trimDecimal(n / 1e3)}K`;
  if (abs >= 100 || Number.isInteger(n)) return `${Math.round(n)}`;
  if (abs >= 10) return n.toFixed(1);
  const fine = n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  return fine === "-0" ? "0" : fine;
}

/** Clip a label to `maxChars` with an ellipsis — SVG has no text-overflow. */
export function truncateLabel(text: string, maxChars: number): string {
  if (maxChars < 2) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

/* ——— scales & domains ——— */

/** Map `domain` linearly onto `range`. Flat domains collapse to the midpoint. */
export function linearScale(
  domain: AxisDomain,
  range: [number, number],
): (v: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  if (span === 0) return () => (r0 + r1) / 2;
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

/**
 * Readable axis ticks. Steps are always 1, 2 or 5 × 10ⁿ — the classic "nice"
 * ladder — so gridlines and labels never fight each other for meaning.
 */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return [];
  let lo = min;
  let hi = max;
  if (lo === hi) {
    const bump = lo === 0 ? 1 : Math.abs(lo) * 0.5;
    lo -= bump;
    hi += bump;
  }
  const n = Math.max(2, count);
  const raw = (hi - lo) / (n - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const clean = (v: number) => Number(v.toPrecision(12));
  const first = clean(Math.ceil(lo / step) * step);
  const ticks: number[] = [];
  for (let t = first; t <= hi + step * 1e-6; t = clean(t + step)) ticks.push(t);
  return ticks;
}

/** A domain padded 5% on both ends so points never kiss the frame. */
export function niceDomain(min: number, max: number): AxisDomain {
  if (min === max) return [min - 1, max + 1];
  const pad = (max - min) * 0.05;
  return [min - pad, max + pad];
}

/** The result of a band scale — ordinal slots over a continuous range. */
export interface BandScale {
  /** Left edge of slot i, in range units. */
  band: (i: number) => number;
  bandWidth: number;
  step: number;
}

/**
 * Ordinal slots over `range` (usually [0, innerW]): `count` evenly spaced
 * bands with inner padding so bars breathe. band(i) returns the left edge.
 */
export function bandScale(
  count: number,
  range: [number, number],
  padding = 0.15,
): BandScale {
  const [r0, r1] = range;
  const n = Math.max(1, count);
  const step = (r1 - r0) / n;
  const bandWidth = step * (1 - clamp(padding, 0, 0.9));
  const band = (i: number) => r0 + i * step + (step - bandWidth) / 2;
  return { band, bandWidth, step };
}

/* ——— path builders ——— */

/** Two-decimal coordinate formatter — keeps path strings small and legible. */
const f = (n: number): string => (Math.round(n * 100) / 100).toString();

/** Straight polyline through `points`, in the order given. */
export function linePath(points: ChartPoint[]): string {
  if (points.length === 0) return "";
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${f(p.x)} ${f(p.y)}`)
    .join(" ");
}

/**
 * Smooth path via Catmull-Rom converted to cubic Béziers. tension 1 is the
 * classic spline; 0.5 reads calmer and is the house default. `closed` wraps
 * the curve through the last→first edge for radar polygons.
 */
export function catmullRomPath(
  points: ChartPoint[],
  tension = 0.5,
  closed = false,
): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M ${f(points[0].x)} ${f(points[0].y)}`;
  if (n === 2) return linePath(points);
  const k = tension / 6;
  const at = (i: number): ChartPoint => {
    if (closed) return points[(i + n) % n];
    return points[clamp(i, 0, n - 1)];
  };
  const segments = closed ? n : n - 1;
  let d = `M ${f(points[0].x)} ${f(points[0].y)}`;
  for (let i = 0; i < segments; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    d += ` C ${f(p1.x + (p2.x - p0.x) * k)} ${f(p1.y + (p2.y - p0.y) * k)},`
      + ` ${f(p2.x - (p3.x - p1.x) * k)} ${f(p2.y - (p3.y - p1.y) * k)},`
      + ` ${f(p2.x)} ${f(p2.y)}`;
  }
  return closed ? `${d} Z` : d;
}

/**
 * Area between `points` and a baseline — either a flat y, or a stacked
 * underside (the series below), which is walked back right-to-left.
 */
export function areaPath(
  points: ChartPoint[],
  baseline: number | ChartPoint[],
): string {
  if (points.length === 0) return "";
  const top = linePath(points);
  if (typeof baseline === "number") {
    return `${top} L ${f(points[points.length - 1].x)} ${f(baseline)}`
      + ` L ${f(points[0].x)} ${f(baseline)} Z`;
  }
  if (baseline.length === 0) return `${top} Z`;
  const under = baseline.slice().reverse();
  return `${top} ${under.map((p) => `L ${f(p.x)} ${f(p.y)}`).join(" ")} Z`;
}

/**
 * Annular sector (donut slice) centered on (cx, cy), from `startAngle` to
 * `endAngle` in degrees, 0° at 3 o'clock, sweeping clockwise. rInner 0 yields
 * a pie slice; a full 360° ring is split into two arcs so it renders closed.
 */
export function arcPath(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  startAngle: number,
  endAngle: number,
): string {
  const rad = (d: number) => (d * Math.PI) / 180;
  const pt = (r: number, a: number) =>
    `${f(cx + r * Math.cos(rad(a)))} ${f(cy + r * Math.sin(rad(a)))}`;
  const sweep = endAngle - startAngle;
  const large = Math.abs(sweep) > 180 ? 1 : 0;

  if (rInner <= 0) {
    return `M ${f(cx)} ${f(cy)} L ${pt(rOuter, startAngle)}`
      + ` A ${f(rOuter)} ${f(rOuter)} 0 ${large} 1 ${pt(rOuter, endAngle)} Z`;
  }
  if (Math.abs(sweep) >= 359.999) {
    const mid = startAngle + 180;
    return [
      `M ${pt(rOuter, startAngle)} A ${f(rOuter)} ${f(rOuter)} 0 0 1 ${pt(rOuter, mid)}`,
      `A ${f(rOuter)} ${f(rOuter)} 0 0 1 ${pt(rOuter, endAngle)}`,
      `L ${pt(rInner, endAngle)} A ${f(rInner)} ${f(rInner)} 0 0 0 ${pt(rInner, mid)}`,
      `A ${f(rInner)} ${f(rInner)} 0 0 0 ${pt(rInner, startAngle)} Z`,
    ].join(" ");
  }
  return `M ${pt(rOuter, startAngle)}`
    + ` A ${f(rOuter)} ${f(rOuter)} 0 ${large} 1 ${pt(rOuter, endAngle)}`
    + ` L ${pt(rInner, endAngle)}`
    + ` A ${f(rInner)} ${f(rInner)} 0 ${large} 0 ${pt(rInner, startAngle)} Z`;
}

/**
 * Bar rectangle with rounded corners on one side — "top" for columns,
 * "right" for rows. The radius clamps itself to whatever actually fits,
 * so tiny bars never pinch into blobs.
 */
export function barPath(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  side: "top" | "right" = "top",
): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (side === "top") {
    return `M ${f(x)} ${f(y + h)}`
      + ` L ${f(x)} ${f(y + rr)} Q ${f(x)} ${f(y)} ${f(x + rr)} ${f(y)}`
      + ` L ${f(x + w - rr)} ${f(y)} Q ${f(x + w)} ${f(y)} ${f(x + w)} ${f(y + rr)}`
      + ` L ${f(x + w)} ${f(y + h)} Z`;
  }
  return `M ${f(x)} ${f(y)}`
    + ` L ${f(x + w - rr)} ${f(y)} Q ${f(x + w)} ${f(y)} ${f(x + w)} ${f(y + rr)}`
    + ` L ${f(x + w)} ${f(y + h - rr)} Q ${f(x + w)} ${f(y + h)} ${f(x + w - rr)} ${f(y + h)}`
    + ` L ${f(x)} ${f(y + h)} Z`;
}

/* ——— statistics ——— */

/** Bucket `values` into `bins` equal-width buckets. `bucket` is the lower edge. */
export function histogram(
  values: number[],
  bins = 10,
): { bucket: number; count: number }[] {
  const n = Math.max(1, Math.floor(bins));
  if (values.length === 0) return [];
  const [min, max] = extent(values);
  if (min === max) return [{ bucket: min, count: values.length }];
  const width = (max - min) / n;
  const counts = new Array<number>(n).fill(0);
  for (const v of values) {
    const idx = clamp(Math.floor((v - min) / width), 0, n - 1);
    counts[idx] += 1;
  }
  return counts.map((count, i) => ({ bucket: min + i * width, count }));
}
