import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BarChart,
  DonutChart,
  HeatmapChart,
  ScatterChart,
  StackedBarChart,
} from "./index";

/* Charts must survive the shapes real data takes at the edges of a day:
   nothing yet (empty arrays), one lonely point, and all-zero values. */

type Case = { name: string; render: () => string };

const W = 320;
const H = 160;

const cases: Case[] = [
  { name: "BarChart empty", render: () => renderToStaticMarkup(createElement(BarChart, { data: [], width: W, height: H, ariaLabel: "bar" })) },
  { name: "BarChart zeros", render: () => renderToStaticMarkup(createElement(BarChart, { data: [{ label: "a", value: 0 }, { label: "b", value: 0 }], width: W, height: H, ariaLabel: "bar" })) },
  { name: "StackedBarChart empty", render: () => renderToStaticMarkup(createElement(StackedBarChart, { data: [], segments: [], width: W, height: H, ariaLabel: "stacked" })) },
  { name: "StackedBarChart data without segments", render: () => renderToStaticMarkup(createElement(StackedBarChart, { data: [{ label: "a", value: 1 }], segments: [], width: W, height: H, ariaLabel: "stacked" })) },
  { name: "StackedBarChart segments without data", render: () => renderToStaticMarkup(createElement(StackedBarChart, { data: [], segments: [{ id: "s", label: "S", values: [] }], width: W, height: H, ariaLabel: "stacked" })) },
  { name: "DonutChart empty", render: () => renderToStaticMarkup(createElement(DonutChart, { data: [], width: W, height: H, ariaLabel: "donut" })) },
  { name: "DonutChart zeros", render: () => renderToStaticMarkup(createElement(DonutChart, { data: [{ label: "a", value: 0 }], width: W, height: H, ariaLabel: "donut" })) },
  { name: "HeatmapChart empty", render: () => renderToStaticMarkup(createElement(HeatmapChart, { cells: [], rows: 3, cols: 3, width: W, height: H, ariaLabel: "heat" })) },
  { name: "HeatmapChart zero size", render: () => renderToStaticMarkup(createElement(HeatmapChart, { cells: [], rows: 0, cols: 0, width: W, height: H, ariaLabel: "heat" })) },
  { name: "ScatterChart empty", render: () => renderToStaticMarkup(createElement(ScatterChart, { points: [], width: W, height: H, ariaLabel: "scatter" })) },
];

describe("chart edge shapes never crash", () => {
  for (const c of cases) {
    it(c.name, () => {
      expect(typeof c.render()).toBe("string");
    });
  }
});
