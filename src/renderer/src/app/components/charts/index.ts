"use client";

/* ============================================================================
   CHARTS — BARREL
   ----------------------------------------------------------------------------
   One import surface for the whole library: every renderer, the frame
   furniture, the legend and tooltip, the pure scales, and the type vocabulary.
   ========================================================================= */

/* ——— renderers ——— */

export { BarChart } from "./bar-chart";
export { StackedBarChart } from "./stacked-bar-chart";
export { DonutChart } from "./donut-chart";
export { HeatmapChart } from "./heatmap-chart";
export { ScatterChart } from "./scatter-chart";

/* ——— the second generation: context, hierarchy, flow, radial ——— */


/* ——— data states & the category wheel ——— */


/* ——— frame, legend, tooltip ——— */

export {
  ChartAxisLabel,
  ChartFrame,
  ChartGridlines,
  chartColorToken,
  chartColorVar,
  type FrameDims,
} from "./chart-frame";
export { ChartLegend, useActiveSeries, type LegendSeries } from "./chart-legend";
export { ChartTooltip, type TooltipRow } from "./chart-tooltip";

/* ——— scales & types ——— */

export * from "./scales";
export * from "./types";
