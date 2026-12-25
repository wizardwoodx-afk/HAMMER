/**
 * @cowork/engine — dataplane: bounded scalar function registry for expressions.
 *
 * Every callable except the two lazy forms (`if` and `coalesce`, handled by
 * the evaluator) is declared here as data: name, arity bounds, result kind and
 * a pure `eval` over cells. The surface is discoverable, auditable and
 * impossible to shadow accidentally. All functions are null-propagating
 * unless they exist to manage nulls, and every result is finite.
 */

import type { CellValue, ColumnKind } from "../types";
import { renderCellToString } from "../frame";
import { dataError, DATA_ERROR_CODES } from "../errors";

/** One registered scalar function. */
export interface ScalarFunction {
  readonly name: string;
  readonly minArgs: number;
  /** `Infinity` marks a variadic function. */
  readonly maxArgs: number;
  readonly returnKind: ColumnKind;
  readonly summary: string;
  readonly eval: (args: readonly CellValue[]) => CellValue;
}

function num(value: CellValue): number | null {
  if (value === null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function str(value: CellValue): string | null {
  return value === null ? null : renderCellToString(value);
}

function bool(value: CellValue): boolean | null {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const token = value.trim().toLowerCase();
    if (token === "true" || token === "1" || token === "yes") return true;
    if (token === "false" || token === "0" || token === "no") return false;
    return null;
  }
  return null;
}

function roundTo(value: number, digits: number): number {
  const factor = Math.pow(10, Math.min(12, Math.max(0, Math.trunc(digits))));
  const scaled = value * factor;
  const rounded = scaled >= 0 ? Math.floor(scaled + 0.5) : Math.ceil(scaled - 0.5);
  return rounded / factor;
}

const REGISTRY: readonly ScalarFunction[] = Object.freeze([
  {
    name: "abs",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "number",
    summary: "Absolute value.",
    eval: (args) => {
      const value = num(args[0] ?? null);
      return value === null ? null : Math.abs(value);
    },
  },
  {
    name: "round",
    minArgs: 1,
    maxArgs: 2,
    returnKind: "number",
    summary: "Round to digits decimals, half away from zero.",
    eval: (args) => {
      const value = num(args[0] ?? null);
      if (value === null) return null;
      return roundTo(value, num(args[1] ?? null) ?? 0);
    },
  },
  {
    name: "floor",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "number",
    summary: "Largest integer at most the value.",
    eval: (args) => {
      const value = num(args[0] ?? null);
      return value === null ? null : Math.floor(value);
    },
  },
  {
    name: "ceil",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "number",
    summary: "Smallest integer at least the value.",
    eval: (args) => {
      const value = num(args[0] ?? null);
      return value === null ? null : Math.ceil(value);
    },
  },
  {
    name: "sqrt",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "number",
    summary: "Square root; negative input yields null.",
    eval: (args) => {
      const value = num(args[0] ?? null);
      return value === null || value < 0 ? null : Math.sqrt(value);
    },
  },
  {
    name: "pow",
    minArgs: 2,
    maxArgs: 2,
    returnKind: "number",
    summary: "Base raised to exponent.",
    eval: (args) => {
      const base = num(args[0] ?? null);
      const exponent = num(args[1] ?? null);
      if (base === null || exponent === null) return null;
      const result = Math.pow(base, exponent);
      return Number.isFinite(result) ? result : null;
    },
  },
  {
    name: "mod",
    minArgs: 2,
    maxArgs: 2,
    returnKind: "number",
    summary: "Modulo with the dividend's sign.",
    eval: (args) => {
      const a = num(args[0] ?? null);
      const b = num(args[1] ?? null);
      return a === null || b === null || b === 0 ? null : a % b;
    },
  },
  {
    name: "min",
    minArgs: 1,
    maxArgs: Infinity,
    returnKind: "number",
    summary: "Minimum across all arguments.",
    eval: (args) => {
      let best: number | null = null;
      for (const arg of args) {
        const value = num(arg);
        if (value === null) continue;
        if (best === null || value < best) best = value;
      }
      return best;
    },
  },
  {
    name: "max",
    minArgs: 1,
    maxArgs: Infinity,
    returnKind: "number",
    summary: "Maximum across all arguments.",
    eval: (args) => {
      let best: number | null = null;
      for (const arg of args) {
        const value = num(arg);
        if (value === null) continue;
        if (best === null || value > best) best = value;
      }
      return best;
    },
  },
  {
    name: "clamp",
    minArgs: 3,
    maxArgs: 3,
    returnKind: "number",
    summary: "Constrain a value into [lo, hi].",
    eval: (args) => {
      const value = num(args[0] ?? null);
      const lo = num(args[1] ?? null);
      const hi = num(args[2] ?? null);
      return value === null || lo === null || hi === null ? null : Math.min(Math.max(value, lo), hi);
    },
  },
  {
    name: "len",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "number",
    summary: "String length in UTF-16 code units.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      return value === null ? null : value.length;
    },
  },
  {
    name: "lower",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "string",
    summary: "Lowercase a string.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      return value === null ? null : value.toLowerCase();
    },
  },
  {
    name: "upper",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "string",
    summary: "Uppercase a string.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      return value === null ? null : value.toUpperCase();
    },
  },
  {
    name: "trim",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "string",
    summary: "Trim surrounding whitespace.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      return value === null ? null : value.trim();
    },
  },
  {
    name: "substring",
    minArgs: 2,
    maxArgs: 3,
    returnKind: "string",
    summary: "Substring from a 0-based start with optional clamped length.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      if (value === null) return null;
      const startRaw = num(args[1] ?? null);
      if (startRaw === null) return null;
      const start = Math.min(Math.max(Math.trunc(startRaw), 0), value.length);
      if (args.length > 2) {
        const lengthRaw = num(args[2] ?? null);
        if (lengthRaw === null) return null;
        const length = Math.min(Math.max(Math.trunc(lengthRaw), 0), value.length - start);
        return value.slice(start, start + length);
      }
      return value.slice(start);
    },
  },
  {
    name: "replace",
    minArgs: 3,
    maxArgs: 3,
    returnKind: "string",
    summary: "Replace every occurrence of a needle.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      const needle = str(args[1] ?? null);
      const replacement = str(args[2] ?? null);
      if (value === null || needle === null || replacement === null) return null;
      return needle.length === 0 ? value : value.split(needle).join(replacement);
    },
  },
  {
    name: "contains",
    minArgs: 2,
    maxArgs: 2,
    returnKind: "boolean",
    summary: "Whether a string contains a needle.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      const needle = str(args[1] ?? null);
      return value === null || needle === null ? null : needle.length === 0 || value.includes(needle);
    },
  },
  {
    name: "starts_with",
    minArgs: 2,
    maxArgs: 2,
    returnKind: "boolean",
    summary: "Whether a string starts with a prefix.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      const prefix = str(args[1] ?? null);
      return value === null || prefix === null ? null : value.startsWith(prefix);
    },
  },
  {
    name: "ends_with",
    minArgs: 2,
    maxArgs: 2,
    returnKind: "boolean",
    summary: "Whether a string ends with a suffix.",
    eval: (args) => {
      const value = str(args[0] ?? null);
      const suffix = str(args[1] ?? null);
      return value === null || suffix === null ? null : value.endsWith(suffix);
    },
  },
  {
    name: "ifnull",
    minArgs: 2,
    maxArgs: 2,
    returnKind: "string",
    summary: "Two-argument coalesce.",
    eval: (args) => (args[0] !== null ? (args[0] ?? null) : (args[1] ?? null)),
  },
  {
    name: "is_null",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "boolean",
    summary: "True when the argument is null.",
    eval: (args) => args[0] === null,
  },
  {
    name: "to_number",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "number",
    summary: "Parse a number; unparseable yields null.",
    eval: (args) => num(args[0] ?? null),
  },
  {
    name: "to_string",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "string",
    summary: "Render any cell as a string.",
    eval: (args) => (args[0] === null ? null : renderCellToString(args[0] ?? null)),
  },
  {
    name: "to_bool",
    minArgs: 1,
    maxArgs: 1,
    returnKind: "boolean",
    summary: "Parse a boolean (true/false/1/0/yes/no).",
    eval: (args) => bool(args[0] ?? null),
  },
]);

/** UTC datetime extractors, added as one homogeneous block. */
const DATETIME_EXTRACTORS: readonly ScalarFunction[] = Object.freeze(
  (
    [
      ["year", (d: Date) => d.getUTCFullYear()],
      ["month", (d: Date) => d.getUTCMonth() + 1],
      ["day", (d: Date) => d.getUTCDate()],
      ["hour", (d: Date) => d.getUTCHours()],
      ["minute", (d: Date) => d.getUTCMinutes()],
      ["second", (d: Date) => d.getUTCSeconds()],
      ["weekday", (d: Date) => d.getUTCDay()],
    ] as const
  ).map(([name, getter]) => ({
    name,
    minArgs: 1,
    maxArgs: 1,
    returnKind: "number" as const,
    summary: `UTC ${name} of an epoch-millis datetime.`,
    eval: (args: readonly CellValue[]): CellValue => {
      const value = num(args[0] ?? null);
      return value === null ? null : getter(new Date(value));
    },
  })),
);

const ALL_FUNCTIONS: readonly ScalarFunction[] = Object.freeze([
  ...REGISTRY,
  ...DATETIME_EXTRACTORS,
]);

const BY_NAME: ReadonlyMap<string, ScalarFunction> = new Map(
  ALL_FUNCTIONS.map((fn) => [fn.name, fn]),
);

/** Resolve a function by lowercased name. */
export function lookupScalarFunction(name: string): ScalarFunction | undefined {
  return BY_NAME.get(name);
}

/** All registered functions, sorted by name. */
export function listScalarFunctions(): readonly ScalarFunction[] {
  return [...ALL_FUNCTIONS].sort((a, b) => a.name.localeCompare(b.name));
}

/** Validate call arity; unknown names are handled by the evaluator. */
export function checkFunctionArity(name: string, argCount: number): void {
  const fn = lookupScalarFunction(name);
  if (fn === undefined) return;
  if (argCount < fn.minArgs || argCount > fn.maxArgs) {
    const expected =
      fn.minArgs === fn.maxArgs
        ? String(fn.minArgs)
        : fn.maxArgs === Infinity
          ? `at least ${String(fn.minArgs)}`
          : `${String(fn.minArgs)}..${String(fn.maxArgs)}`;
    throw dataError(
      DATA_ERROR_CODES.parse,
      `function ${name}() expects ${expected} argument(s), got ${String(argCount)}`,
      { function: name, args: argCount },
    );
  }
}

/**
 * Apply a non-lazy function elementwise. A throw inside a function becomes
 * null so a cell pipeline never crashes on data.
 */
export function applyScalarFunction(fn: ScalarFunction, args: readonly CellValue[]): CellValue {
  try {
    const result = fn.eval(args);
    return result === undefined ? null : result;
  } catch {
    return null;
  }
}
