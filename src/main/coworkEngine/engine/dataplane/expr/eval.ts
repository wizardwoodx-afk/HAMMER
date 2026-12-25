/**
 * @cowork/engine — dataplane: expression evaluator (AST interpreter).
 *
 * `compileExpression` walks the AST once and produces a closure tree
 * `RowFn = (row) => CellValue`. Column references read per row from the typed
 * column; literals ignore the row. There is no eval(), no Function constructor
 * and no re-parsing. Unknown columns and functions fail at compile time with
 * suggestions, so data never crashes mid-scan.
 *
 * Semantics are SQL-flavoured: null-propagating arithmetic, three-valued
 * boolean logic, `+` degrading to concatenation for strings, null comparisons
 * yielding null, and lazy `if`/`coalesce`.
 */

import type { CellValue, ColumnKind } from "../types";
import { compareCells, renderCellToString } from "../frame";
import type { DataColumn } from "../frame";
import { dataError, DATA_ERROR_CODES } from "../errors";
import type { ExprNode } from "./ast";
import { BINARY_OPS } from "./ast";
import {
  applyScalarFunction,
  checkFunctionArity,
  listScalarFunctions,
  lookupScalarFunction,
} from "./functions";

/** A compiled per-row evaluator. */
export type RowFn = (row: number) => CellValue;

/** Structural view of the frame the compiler needs. */
export interface EvalContext {
  readonly rowCount: number;
  readonly columnNames: readonly string[];
  getColumn(name: string): DataColumn | undefined;
}

/** Build an evaluator context from a frame-like structure. */
export function makeEvalContext(frame: {
  readonly rowCount: number;
  readonly columnNames: readonly string[];
  column(name: string): DataColumn | undefined;
}): EvalContext {
  return {
    rowCount: frame.rowCount,
    columnNames: frame.columnNames,
    getColumn: (name) => frame.column(name),
  };
}

function suggestNames(name: string, available: readonly string[]): string {
  const lower = name.toLowerCase();
  const close = available
    .filter((candidate) => candidate.toLowerCase().includes(lower) || lower.includes(candidate.toLowerCase()))
    .slice(0, 4);
  return close.length > 0 ? ` Did you mean: ${close.join(", ")}?` : "";
}

function applyArithmetic(op: "-" | "*" | "/" | "%", a: CellValue, b: CellValue): CellValue {
  if (a === null || b === null || typeof a !== "number" || typeof b !== "number") return null;
  switch (op) {
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? null : a / b;
    case "%":
      return b === 0 ? null : a % b;
  }
}

function addOrConcat(a: CellValue, b: CellValue): CellValue {
  if (a === null || b === null) return null;
  if (typeof a === "string" || typeof b === "string") {
    return renderCellToString(a) + renderCellToString(b);
  }
  if (typeof a === "number" && typeof b === "number") return a + b;
  return renderCellToString(a) + renderCellToString(b);
}

function not3(value: CellValue): CellValue {
  return value === null ? null : value !== true;
}

function and3(a: CellValue, b: CellValue): CellValue {
  if (a === false || b === false) return false;
  if (a === true && b === true) return true;
  return null;
}

function or3(a: CellValue, b: CellValue): CellValue {
  if (a === true || b === true) return true;
  if (a === false && b === false) return false;
  return null;
}

function compare3(
  op: "=" | "!=" | "<" | "<=" | ">" | ">=",
  a: CellValue,
  b: CellValue,
): CellValue {
  if (a === null || b === null) return null;
  const cmp = compareCells(a, b);
  switch (op) {
    case "=":
      return cmp === 0;
    case "!=":
      return cmp !== 0;
    case "<":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
    case ">":
      return cmp > 0;
    case ">=":
      return cmp >= 0;
  }
}

function inEquals(a: CellValue, b: CellValue): boolean {
  return a !== null && b !== null && compareCells(a, b) === 0;
}

/** Compile an AST into a per-row function over `ctx`. */
export function compileExpression(ast: ExprNode, ctx: EvalContext): RowFn {
  switch (ast.kind) {
    case "lit": {
      const value = ast.value;
      return () => value;
    }
    case "ident": {
      const column = ctx.getColumn(ast.name);
      if (column === undefined) {
        throw dataError(
          DATA_ERROR_CODES.notFound,
          `unknown column '${ast.name}' in expression${suggestNames(ast.name, ctx.columnNames)}`,
          { column: ast.name },
        );
      }
      return (row) => column.at(row);
    }
    case "unary": {
      const operand = compileExpression(ast.operand, ctx);
      if (ast.op === "not") return (row) => not3(operand(row));
      return (row) => {
        const value = operand(row);
        if (value === null) return null;
        if (typeof value === "number") return ast.op === "-" ? -value : value;
        if (typeof value === "boolean") return ast.op === "-" ? (value ? -1 : 0) : value ? 1 : 0;
        return null;
      };
    }
    case "binary": {
      if (!BINARY_OPS.includes(ast.op)) {
        throw dataError(DATA_ERROR_CODES.internal, `unsupported binary op '${ast.op}'`);
      }
      const left = compileExpression(ast.left, ctx);
      const right = compileExpression(ast.right, ctx);
      switch (ast.op) {
        case "+":
          return (row) => addOrConcat(left(row), right(row));
        case "-":
        case "*":
        case "/":
        case "%": {
          // SAFETY: the enclosing switch narrows `ast.op` to these four operators.
          const arithmeticOp = ast.op as "-" | "*" | "/" | "%";
          return (row) => applyArithmetic(arithmeticOp, left(row), right(row));
        }
        case "and":
          return (row) => and3(left(row), right(row));
        case "or":
          return (row) => or3(left(row), right(row));
        case "concat":
          return (row) => {
            const a = left(row);
            const b = right(row);
            return a === null || b === null ? null : renderCellToString(a) + renderCellToString(b);
          };
        case "=":
        case "!=":
        case "<":
        case "<=":
        case ">":
        case ">=": {
          // SAFETY: the enclosing switch narrows `ast.op` to a comparison operator.
          const cmpOp = ast.op as "=" | "!=" | "<" | "<=" | ">" | ">=";
          return (row) => compare3(cmpOp, left(row), right(row));
        }
      }
      break;
    }
    case "in": {
      const operand = compileExpression(ast.operand, ctx);
      const options = ast.options.map((option) => compileExpression(option, ctx));
      return (row) => {
        const target = operand(row);
        if (target === null) return null;
        let sawNull = false;
        for (const option of options) {
          const candidate = option(row);
          if (candidate === null) {
            sawNull = true;
            continue;
          }
          if (inEquals(target, candidate)) return !ast.negated;
        }
        return sawNull ? null : ast.negated;
      };
    }
    case "isnull": {
      const operand = compileExpression(ast.operand, ctx);
      return (row) => (operand(row) === null) !== ast.negated;
    }
    case "call":
      return compileCall(ast, ctx);
    case "ternary": {
      const condition = compileExpression(ast.condition, ctx);
      const thenExpr = compileExpression(ast.thenExpr, ctx);
      const elseExpr = compileExpression(ast.elseExpr, ctx);
      return (row) => {
        const cond = condition(row);
        if (cond === null) return null;
        return cond === true ? thenExpr(row) : elseExpr(row);
      };
    }
  }
  throw dataError(DATA_ERROR_CODES.internal, "unhandled expression node");
}

function compileCall(
  ast: Extract<ExprNode, { kind: "call" }>,
  ctx: EvalContext,
): RowFn {
  const name = ast.name;
  checkFunctionArity(name, ast.args.length);

  if (name === "if") {
    if (ast.args.length !== 3) {
      throw dataError(DATA_ERROR_CODES.parse, "if() expects exactly 3 arguments");
    }
    const condition = compileExpression(ast.args[0], ctx);
    const thenFn = compileExpression(ast.args[1], ctx);
    const elseFn = compileExpression(ast.args[2], ctx);
    return (row) => {
      const cond = condition(row);
      if (cond === null) return null;
      return cond === true ? thenFn(row) : elseFn(row);
    };
  }

  if (name === "coalesce" || name === "ifnull") {
    const args = ast.args.map((arg) => compileExpression(arg, ctx));
    if (args.length === 0) {
      throw dataError(DATA_ERROR_CODES.parse, "coalesce() needs at least one argument");
    }
    return (row) => {
      for (const arg of args) {
        const value = arg(row);
        if (value !== null) return value;
      }
      return null;
    };
  }

  const fn = lookupScalarFunction(name);
  if (fn === undefined) {
    const available = listScalarFunctions().slice(0, 8).map((f) => f.name).join(", ");
    throw dataError(
      DATA_ERROR_CODES.parse,
      `unknown function '${name}'${suggestNames(name, listScalarFunctions().map((f) => f.name))} (registered: ${available}, …)`,
      { function: name },
    );
  }
  const argFns = ast.args.map((arg) => compileExpression(arg, ctx));
  return (row) => {
    const values: CellValue[] = new Array(argFns.length);
    for (let i = 0; i < argFns.length; i++) values[i] = argFns[i]?.(row) ?? null;
    return applyScalarFunction(fn, values);
  };
}

/** Merge two result kinds for branches/coalesce (null yields to the other). */
function mergeKinds(a: ColumnKind, b: ColumnKind): ColumnKind {
  if (a === b) return a;
  if (a === "null") return b;
  if (b === "null") return a;
  if ((a === "number" && b === "datetime") || (a === "datetime" && b === "number")) return "number";
  return "string";
}

/** Statically infer an expression's result kind without evaluating it. */
export function inferExprKind(ast: ExprNode, ctx: EvalContext): ColumnKind {
  switch (ast.kind) {
    case "lit":
      if (ast.value === null) return "null";
      if (typeof ast.value === "number") return "number";
      if (typeof ast.value === "boolean") return "boolean";
      return "string";
    case "ident":
      return ctx.getColumn(ast.name)?.kind ?? "string";
    case "unary":
      return ast.op === "not" ? "boolean" : "number";
    case "binary":
      switch (ast.op) {
        case "and":
        case "or":
          return "boolean";
        case "concat":
          return "string";
        case "+": {
          const left = inferExprKind(ast.left, ctx);
          const right = inferExprKind(ast.right, ctx);
          if (left === "string" || right === "string") return "string";
          if (["number", "datetime"].includes(left) || ["number", "datetime"].includes(right)) return "number";
          return "string";
        }
        case "-":
        case "*":
        case "/":
        case "%":
          return "number";
        default:
          return "boolean";
      }
    case "in":
    case "isnull":
      return "boolean";
    case "ternary":
      return mergeKinds(inferExprKind(ast.thenExpr, ctx), inferExprKind(ast.elseExpr, ctx));
    case "call":
      if (ast.name === "if") {
        const thenNode = ast.args[1] ?? { kind: "lit" as const, value: null };
        const elseNode = ast.args[2] ?? { kind: "lit" as const, value: null };
        return mergeKinds(inferExprKind(thenNode, ctx), inferExprKind(elseNode, ctx));
      }
      if (ast.name === "coalesce" || ast.name === "ifnull") {
        let merged: ColumnKind = "null";
        for (const arg of ast.args) merged = mergeKinds(merged, inferExprKind(arg, ctx));
        return merged;
      }
      return lookupScalarFunction(ast.name)?.returnKind ?? "string";
  }
}
