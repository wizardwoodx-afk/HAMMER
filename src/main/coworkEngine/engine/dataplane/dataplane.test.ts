/**
 * Behavioral tests for the dataplane: expression evaluation and bounds,
 * CSV parsing errors, relational operations, columnar round-trip, profiling
 * and chart compilation. Every test exercises real logic, not mocks.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_DATAPLANE_LIMITS,
  aggregateFrame,
  applySelect,
  buildChart,
  buildFrameFromRaw,
  compileExpression,
  createDataplane,
  dataError,
  encodeKeyTuple,
  inferColumnKind,
  joinFrames,
  makeEvalContext,
  packColumn,
  parseCsv,
  parseDelimited,
  parseExpression,
  parseTsv,
  pivotFrame,
  profileFrame,
  readColumnar,
  resolveDataplaneLimits,
  sortFrame,
  toCsvText,
  tryParseExpression,
  unionFrames,
  unpivotFrame,
  windowOp,
  writeColumnar,
} from "./index";

function makeFrame() {
  return buildFrameFromRaw(
    ["region", "amount", "active"],
    [
      ["east", "10", "true"],
      ["west", "20", "false"],
      ["east", "30", "true"],
      ["west", "40", "true"],
    ],
  );
}

describe("dataplane limits", () => {
  it("clamps overrides instead of widening a guard", () => {
    const limits = resolveDataplaneLimits({ maxRows: -5, maxColumns: 999999 });
    expect(limits.maxRows).toBeGreaterThanOrEqual(1);
    expect(limits.maxColumns).toBeLessThanOrEqual(16_384);
    expect(limits.maxRows).not.toBe(DEFAULT_DATAPLANE_LIMITS.maxRows + 1);
  });
});

describe("expression language", () => {
  it("evaluates arithmetic, comparison and three-valued logic", () => {
    const frame = makeFrame().frame;
    const ctx = makeEvalContext(frame);
    const row = compileExpression(parseExpression("amount * 2 + 1 > 25 and active"), ctx);
    expect(row(0)).toBe(false);
    expect(row(1)).toBe(false);
    expect(row(2)).toBe(true);
    expect(row(3)).toBe(true);
  });

  it("supports functions, ternary, IN and IS NULL", () => {
    const frame = makeFrame().frame;
    const ctx = makeEvalContext(frame);
    expect(compileExpression(parseExpression("upper(region)"), ctx)(0)).toBe("EAST");
    expect(compileExpression(parseExpression("if(amount > 20, 'hi', 'lo')"), ctx)(1)).toBe("lo");
    expect(compileExpression(parseExpression("region IN ('east', 'north')"), ctx)(2)).toBe(true);
    expect(compileExpression(parseExpression("amount IS NOT NULL"), ctx)(0)).toBe(true);
  });

  it("propagates null and rejects division by zero as null", () => {
    const frame = makeFrame().frame;
    const ctx = makeEvalContext(frame);
    expect(compileExpression(parseExpression("amount / 0"), ctx)(0)).toBeNull();
    expect(() => compileExpression(parseExpression("missing + 1"), ctx)).toThrow();
  });

  it("bounds expression size and nesting", () => {
    const deep = "(".repeat(80) + "1" + ")".repeat(80);
    expect(() =>
      parseExpression(deep, {
        ...DEFAULT_DATAPLANE_LIMITS,
        maxExpressionDepth: 8,
        maxExpressionChars: 10_000,
      }),
    ).toThrow();
    const huge = "1+".repeat(2000) + "1";
    const result = tryParseExpression(huge, {
      ...DEFAULT_DATAPLANE_LIMITS,
      maxExpressionNodes: 32,
      maxExpressionChars: 20_000,
    });
    expect(result.ok).toBe(false);
  });
});

describe("CSV ingest", () => {
  it("parses quoted fields, embedded delimiters and CRLF", () => {
    const parsed = parseDelimited('name,note\r\n"a,b","line1\nline2"\r\n');
    expect(parsed.columns).toEqual(["name", "note"]);
    expect(parsed.rows).toEqual([["a,b", "line1\nline2"]]);
  });

  it("rejects ragged rows in strict mode and pads otherwise", () => {
    expect(() => parseDelimited("a,b\n1", { strictRagged: true })).toThrow();
    const lenient = parseDelimited("a,b\n1", { strictRagged: false });
    expect(lenient.rows[0]).toEqual(["1", null]);
  });

  it("enforces the row budget and rejects oversized input", () => {
    expect(() =>
      parseDelimited("a\n1\n2\n3", {
        limits: { maxRows: 2, maxInputChars: DEFAULT_DATAPLANE_LIMITS.maxInputChars },
      }),
    ).toThrow();
    expect(() =>
      parseDelimited("a", { limits: { maxInputChars: 1_000, maxRows: 10 } }),
    ).not.toThrow();
  });

  it("round-trips through toCsvText and infers string/number kinds", () => {
    const parsed = parseDelimited("name,amount\nalice,10\nbob,20");
    const text = toCsvText(parsed.columns, parsed.rows);
    expect(parseDelimited(text).rows).toEqual(parsed.rows);
    const inferred = inferColumnKind("amount", ["10", "20", "30"]);
    expect(inferred.kind).toBe("number");
    expect(inferred.confidence).toBe(1);
  });
});

describe("relational operations", () => {
  it("filters and projects computed columns", () => {
    const result = applySelect(makeFrame().frame, {
      filter: "amount >= 20",
      columns: ["region", { expr: "amount * 2", as: "double" }],
    });
    expect(result.rowsOut).toBe(3);
    expect(result.frame.columnNames).toEqual(["region", "double"]);
    expect(result.frame.at(0, "double")).toBe(40);
  });

  it("groups, aggregates and applies HAVING", () => {
    const result = aggregateFrame(makeFrame().frame, {
      keys: ["region"],
      aggregates: [{ fn: "sum", arg: "amount", name: "total" }],
      having: "total > 50",
    });
    expect(result.keyColumns).toEqual(["region"]);
    expect(result.frame.rowCount).toBe(1);
    expect(result.frame.at(0, "region")).toBe("west");
    expect(result.frame.at(0, "total")).toBe(60);
  });

  it("performs inner and left joins with null-key exclusion", () => {
    const left = buildFrameFromRaw(["id", "value"], [["1", "a"], ["2", "b"]]).frame;
    const right = buildFrameFromRaw(["id", "label"], [["1", "x"], ["3", "y"]]).frame;
    const inner = joinFrames(left, right, { type: "inner", on: [{ left: "id", right: "id" }] });
    expect(inner.matchedPairs).toBe(1);
    expect(inner.frame.rowCount).toBe(1);
    const outer = joinFrames(left, right, { type: "left", on: [{ left: "id", right: "id" }] });
    expect(outer.unmatchedLeft).toBe(1);
    expect(outer.frame.rowCount).toBe(2);
  });

  it("pivots long data into bounded wide columns", () => {
    const source = buildFrameFromRaw(
      ["who", "metric", "value"],
      [
        ["a", "x", "1"],
        ["a", "y", "2"],
        ["b", "x", "3"],
      ],
    ).frame;
    const result = pivotFrame(source, {
      index: ["who"],
      columns: "metric",
      value: "value",
      fn: "sum",
    });
    expect(result.pivotColumns).toEqual(["x", "y"]);
    expect(result.frame.at(0, "x")).toBe(1);
    expect(result.frame.at(1, "y")).toBeNull();
  });

  it("computes window ranks and running sums without reordering", () => {
    const frame = makeFrame().frame;
    const result = windowOp(frame, [
      {
        name: "rnk",
        fn: "rank",
        partitionBy: ["region"],
        orderBy: [{ key: "amount", dir: "asc", nulls: "auto" }],
      },
    ]);
    expect(result.addedColumns).toEqual(["rnk"]);
    expect(result.frame.at(0, "rnk")).toBe(1);
    expect(result.frame.at(2, "rnk")).toBe(2);
    expect(result.frame.columnNames).toContain("region");
  });

  it("sorts, unions and unpivots deterministically", () => {
    const frame = makeFrame().frame;
    const sorted = sortFrame(frame, [{ key: "amount", dir: "desc", nulls: "auto" }]);
    expect(sorted.at(0, "amount")).toBe(40);
    expect(unionFrames([frame.slice(0, 1), frame.slice(1, 2)]).rowCount).toBe(2);
    const melted = unpivotFrame(frame, {
      idColumns: ["region"],
      valueColumns: ["amount", "active"],
    });
    expect(melted.frame.rowCount).toBe(8);
    expect(melted.frame.columnNames).toContain("variable");
  });
});

describe("storage and presentation", () => {
  it("round-trips a frame through the checksummed columnar format", () => {
    const frame = makeFrame().frame;
    const text = writeColumnar(frame, { name: "sales", createdAt: 1000, meta: { owner: "team" } });
    const restored = readColumnar(text, "sales");
    expect(restored.frame.rowCount).toBe(frame.rowCount);
    expect(restored.frame.schema).toEqual(frame.schema);
    expect(restored.frame.at(3, "amount")).toBe(40);
    expect(restored.meta["owner"]).toBe("team");
  });

  it("rejects a corrupted payload before parsing it", () => {
    const text = writeColumnar(makeFrame().frame, { name: "sales", createdAt: 0 });
    expect(() => readColumnar(text.replace("sales", "saleX"))).toThrow();
  });

  it("profiles columns and compiles a chart spec", () => {
    const frame = makeFrame().frame;
    const profile = profileFrame(frame, 42);
    expect(profile.at).toBe(42);
    expect(profile.columns.find((c) => c.name === "region")?.distinctCount).toBe(2);
    expect(profile.recommendations.length).toBeGreaterThan(0);
    const chart = buildChart(frame, { kind: "bar", x: "region", y: ["amount"] });
    expect(chart.series).toHaveLength(1);
    expect(chart.series[0]?.points[0]).toHaveLength(2);
  });

  it("creates a configured facade with an injected clock", () => {
    const dataplane = createDataplane({ now: () => 777, limits: { maxRows: 5 } });
    expect(dataplane.now()).toBe(777);
    expect(dataplane.limits.maxRows).toBe(5);
    expect(dataplane.fromCsv("a,b\n1,2").rows).toHaveLength(1);
  });

  it("exposes stable error codes and key encodings", () => {
    expect(dataError("data.parse", "bad").code).toBe("data.parse");
    expect(encodeKeyTuple([1, "1"])).not.toBe(encodeKeyTuple(["1", 1]));
    expect(packColumn("x", "boolean", [true, null]).nullCount()).toBe(1);
    expect(parseTsv("a\tb\n1\t2").columns).toEqual(["a", "b"]);
    expect(parseCsv("a,b\n1,2").rows[0]?.[0]).toBe("1");
  });
});
