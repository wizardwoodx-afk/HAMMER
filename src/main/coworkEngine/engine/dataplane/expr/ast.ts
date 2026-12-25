/**
 * @cowork/engine — dataplane: expression AST.
 *
 * The expression language is a small SQL-flavoured arithmetic/boolean/string
 * grammar evaluated over frames with column-broadcast semantics. The AST is a
 * plain discriminated union: the parser produces it, the evaluator interprets
 * it directly as a closure tree, and nothing ever re-parses or evals source
 * text. Bounds on node count and depth live in the parser.
 */

import type { CellValue } from "../types";

/** Arithmetic, comparison, boolean and concat operators. */
export type BinaryOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "and"
  | "or"
  | "concat";

/** Unary operators. */
export type UnaryOp = "-" | "+" | "not";

/** A literal cell. */
export interface LiteralNode {
  readonly kind: "lit";
  readonly value: CellValue;
}

/** A column reference, kept verbatim (qualified names like `t.col` included). */
export interface IdentNode {
  readonly kind: "ident";
  readonly name: string;
}

/** A unary expression. */
export interface UnaryNode {
  readonly kind: "unary";
  readonly op: UnaryOp;
  readonly operand: ExprNode;
}

/** A binary expression. */
export interface BinaryNode {
  readonly kind: "binary";
  readonly op: BinaryOp;
  readonly left: ExprNode;
  readonly right: ExprNode;
}

/** `expr IN (…)` / `expr NOT IN (…)`. */
export interface InListNode {
  readonly kind: "in";
  readonly operand: ExprNode;
  readonly options: readonly ExprNode[];
  readonly negated: boolean;
}

/** `expr IS NULL` / `expr IS NOT NULL`. */
export interface IsNullNode {
  readonly kind: "isnull";
  readonly operand: ExprNode;
  readonly negated: boolean;
}

/** A scalar function call. */
export interface CallNode {
  readonly kind: "call";
  readonly name: string;
  readonly args: readonly ExprNode[];
}

/** Ternary `condition ? then : else`. */
export interface TernaryNode {
  readonly kind: "ternary";
  readonly condition: ExprNode;
  readonly thenExpr: ExprNode;
  readonly elseExpr: ExprNode;
}

/** Every expression node. */
export type ExprNode =
  | LiteralNode
  | IdentNode
  | UnaryNode
  | BinaryNode
  | InListNode
  | IsNullNode
  | CallNode
  | TernaryNode;

/** All binary operator spellings. */
export const BINARY_OPS: readonly BinaryOp[] = Object.freeze([
  "+",
  "-",
  "*",
  "/",
  "%",
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "and",
  "or",
  "concat",
]);

/** Compact S-expression rendering for errors and debug output. */
export function exprToString(node: ExprNode): string {
  switch (node.kind) {
    case "lit":
      return node.value === null
        ? "NULL"
        : typeof node.value === "string"
          ? `'${node.value}'`
          : String(node.value);
    case "ident":
      return node.name;
    case "unary":
      return `(${node.op} ${exprToString(node.operand)})`;
    case "binary":
      return `(${exprToString(node.left)} ${node.op} ${exprToString(node.right)})`;
    case "in":
      return `(${exprToString(node.operand)} ${node.negated ? "NOT IN" : "IN"} (${node.options.map(exprToString).join(", ")}))`;
    case "isnull":
      return `(${exprToString(node.operand)} IS ${node.negated ? "NOT " : ""}NULL)`;
    case "call":
      return `${node.name}(${node.args.map(exprToString).join(", ")})`;
    case "ternary":
      return `(${exprToString(node.condition)} ? ${exprToString(node.thenExpr)} : ${exprToString(node.elseExpr)})`;
  }
}

/** Collect every referenced column name. */
export function collectIdents(node: ExprNode, into: Set<string> = new Set()): ReadonlySet<string> {
  switch (node.kind) {
    case "lit":
      break;
    case "ident":
      into.add(node.name);
      break;
    case "unary":
      collectIdents(node.operand, into);
      break;
    case "binary":
      collectIdents(node.left, into);
      collectIdents(node.right, into);
      break;
    case "in":
      collectIdents(node.operand, into);
      for (const option of node.options) collectIdents(option, into);
      break;
    case "isnull":
      collectIdents(node.operand, into);
      break;
    case "call":
      for (const arg of node.args) collectIdents(arg, into);
      break;
    case "ternary":
      collectIdents(node.condition, into);
      collectIdents(node.thenExpr, into);
      collectIdents(node.elseExpr, into);
      break;
  }
  return into;
}
