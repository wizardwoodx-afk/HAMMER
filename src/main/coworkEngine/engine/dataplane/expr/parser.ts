/**
 * @cowork/engine — dataplane: expression parser (precedence climbing).
 *
 * Grammar (low to high precedence): ternary, OR, AND, NOT, comparison
 * (including IN / IS NULL), concat, additive, multiplicative, unary, primary.
 * The parser is total: it throws one well-formed `data.parse` error on the
 * first problem, and counts nodes plus nesting depth so a hostile expression
 * cannot exhaust the stack or heap.
 */

import type { DataplaneLimits } from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { dataError, DATA_ERROR_CODES } from "../errors";
import type { EngineError } from "../../shared/errors";
import type { Token } from "./lexer";
import { lexOrThrow } from "./lexer";
import type {
  BinaryNode,
  BinaryOp,
  ExprNode,
  InListNode,
  IsNullNode,
  TernaryNode,
  UnaryNode,
} from "./ast";

const EQUALITY_OPS: ReadonlySet<string> = new Set(["=", "==", "!=", "<>"]);
const ORDERING_OPS: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);

function binaryFromText(text: string): BinaryOp | null {
  switch (text) {
    case "=":
    case "==":
      return "=";
    case "!=":
    case "<>":
      return "!=";
    case "<":
    case "<=":
    case ">":
    case ">=":
    case "+":
    case "-":
    case "*":
    case "/":
    case "%":
      return text;
    case "&":
    case "||":
      return "concat";
    default:
      return null;
  }
}

/** Recursive-descent parser with node and depth budgets. */
class Parser {
  private pos = 0;
  private nodes = 0;
  private depth = 0;

  constructor(
    private readonly source: string,
    private readonly tokens: readonly Token[],
    private readonly limits: DataplaneLimits,
  ) {}

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  private isKeywordAt(offset: number, keyword: string): boolean {
    const token = this.peek(offset);
    return token !== undefined && token.type === "ident" && token.value.toLowerCase() === keyword;
  }

  private isOpAt(offset: number, op: string): boolean {
    const token = this.peek(offset);
    return token !== undefined && token.type === "op" && token.value === op;
  }

  private advance(): Token | undefined {
    const token = this.tokens[this.pos];
    if (token !== undefined) this.pos++;
    return token;
  }

  private fail(message: string, at?: Token): never {
    const token = at ?? this.peek();
    const offset = token === undefined ? this.source.length : token.start;
    throw dataError(DATA_ERROR_CODES.parse, `${message} (at offset ${String(offset)})`, {
      expression: this.source.slice(0, 240),
      offset,
    });
  }

  private expectOp(op: string, what: string): void {
    if (!this.isOpAt(0, op)) this.fail(`expected '${op}' ${what}`);
    this.advance();
  }

  private make<T extends ExprNode>(node: T): T {
    this.nodes++;
    if (this.nodes > this.limits.maxExpressionNodes) {
      this.fail("expression exceeds the node budget");
    }
    return node;
  }

  private enter(): void {
    this.depth++;
    if (this.depth > this.limits.maxExpressionDepth) {
      this.fail("expression exceeds the nesting depth budget");
    }
  }

  private exit(): void {
    this.depth--;
  }

  /** Parse a complete expression, rejecting trailing tokens. */
  parseTop(): ExprNode {
    if (this.tokens.length === 0) this.fail("empty expression");
    const ast = this.parseTernary();
    const rest = this.peek();
    if (rest !== undefined) {
      this.fail(`unexpected token '${rest.value}' after end of expression`, rest);
    }
    return ast;
  }

  private parseTernary(): ExprNode {
    this.enter();
    const condition = this.parseOr();
    if (this.isOpAt(0, "?")) {
      this.advance();
      const thenExpr = this.parseTernary();
      this.expectOp(":", "to close the ternary");
      const elseExpr = this.parseTernary();
      const node: TernaryNode = this.make({ kind: "ternary", condition, thenExpr, elseExpr });
      this.exit();
      return node;
    }
    this.exit();
    return condition;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.isKeywordAt(0, "or")) {
      this.advance();
      const right = this.parseAnd();
      left = this.make({ kind: "binary", op: "or", left, right });
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseNot();
    while (this.isKeywordAt(0, "and")) {
      this.advance();
      const right = this.parseNot();
      left = this.make({ kind: "binary", op: "and", left, right });
    }
    return left;
  }

  private parseNot(): ExprNode {
    if (this.isKeywordAt(0, "not") && !this.isKeywordAt(1, "in")) {
      this.advance();
      const operand = this.parseNot();
      return this.make({ kind: "unary", op: "not", operand });
    }
    return this.parseComparison();
  }

  private parseComparison(): ExprNode {
    const left = this.parseConcat();
    const token = this.peek();
    if (token === undefined) return left;

    if (token.type === "op" && (EQUALITY_OPS.has(token.value) || ORDERING_OPS.has(token.value))) {
      const op = binaryFromText(token.value);
      if (op === null) this.fail(`unsupported operator '${token.value}'`, token);
      this.advance();
      const right = this.parseConcat();
      return this.make<BinaryNode>({ kind: "binary", op, left, right });
    }

    if (token.type === "ident" && token.value.toLowerCase() === "in") {
      this.advance();
      return this.make(this.parseInList(left, false));
    }
    if (
      token.type === "ident" &&
      token.value.toLowerCase() === "not" &&
      this.isKeywordAt(1, "in")
    ) {
      this.advance();
      this.advance();
      return this.make(this.parseInList(left, true));
    }
    if (token.type === "ident" && token.value.toLowerCase() === "is") {
      this.advance();
      const negated = this.isKeywordAt(0, "not");
      if (negated) this.advance();
      if (!this.isKeywordAt(0, "null")) this.fail("expected NULL after IS");
      this.advance();
      return this.make<IsNullNode>({ kind: "isnull", operand: left, negated });
    }
    return left;
  }

  private parseInList(operand: ExprNode, negated: boolean): InListNode {
    this.expectOp("(", "to open the IN list");
    const options: ExprNode[] = [];
    if (!this.isOpAt(0, ")")) {
      for (;;) {
        options.push(this.parseTernary());
        if (this.isOpAt(0, ",")) {
          this.advance();
          continue;
        }
        break;
      }
    }
    this.expectOp(")", "to close the IN list");
    if (options.length === 0) this.fail("IN list must contain at least one option");
    return { kind: "in", operand, options, negated };
  }

  private parseConcat(): ExprNode {
    let left = this.parseAdditive();
    while (this.isOpAt(0, "&") || this.isOpAt(0, "||")) {
      this.advance();
      const right = this.parseAdditive();
      left = this.make({ kind: "binary", op: "concat", left, right });
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    for (;;) {
      if (this.isOpAt(0, "+") || this.isOpAt(0, "-")) {
        const op = this.advance()?.value === "-" ? "-" : "+";
        const right = this.parseMultiplicative();
        left = this.make({ kind: "binary", op, left, right });
        continue;
      }
      return left;
    }
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    for (;;) {
      if (this.isOpAt(0, "*") || this.isOpAt(0, "/") || this.isOpAt(0, "%")) {
        const op = (this.advance()?.value ?? "*") as "*" | "/" | "%";
        const right = this.parseUnary();
        left = this.make({ kind: "binary", op, left, right });
        continue;
      }
      return left;
    }
  }

  private parseUnary(): ExprNode {
    if (this.isOpAt(0, "-") || this.isOpAt(0, "+")) {
      const op = this.advance()?.value === "-" ? "-" : "+";
      const operand = this.parseUnary();
      return this.make<UnaryNode>({ kind: "unary", op, operand });
    }
    if (this.isOpAt(0, "!")) {
      this.fail("bare '!' is not an operator — use NOT or !=");
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    this.enter();
    const token = this.peek();
    if (token === undefined) this.fail("unexpected end of expression");

    if (token.type === "number") {
      this.advance();
      this.exit();
      return this.make({ kind: "lit", value: Number(token.value) });
    }
    if (token.type === "string") {
      this.advance();
      this.exit();
      return this.make({ kind: "lit", value: token.value });
    }
    if (token.type === "ident") {
      const lower = token.value.toLowerCase();
      if (lower === "true" || lower === "false") {
        this.advance();
        this.exit();
        return this.make({ kind: "lit", value: lower === "true" });
      }
      if (lower === "null") {
        this.advance();
        this.exit();
        return this.make({ kind: "lit", value: null });
      }
      if (["and", "or", "not", "in", "is"].includes(lower)) {
        this.fail(`unexpected keyword '${token.value}' in operand position`, token);
      }
      if (this.isOpAt(1, "(")) {
        const name = this.advance()?.value ?? "";
        this.advance();
        const args: ExprNode[] = [];
        if (!this.isOpAt(0, ")")) {
          for (;;) {
            args.push(this.parseTernary());
            if (this.isOpAt(0, ",")) {
              this.advance();
              continue;
            }
            break;
          }
        }
        this.expectOp(")", `to close the call to ${name}`);
        this.exit();
        return this.make({ kind: "call", name: name.toLowerCase(), args });
      }
      this.advance();
      this.exit();
      return this.make({ kind: "ident", name: token.value });
    }
    if (token.type === "op" && token.value === "(") {
      this.advance();
      const inner = this.parseTernary();
      this.expectOp(")", "to close the parenthesized expression");
      this.exit();
      return inner;
    }
    this.fail(`unexpected token '${token.value}'`, token);
  }
}

/**
 * Parse an expression into an AST, throwing one `data.parse` error on the
 * first problem. Inputs and AST size are bounded by {@link DataplaneLimits}.
 */
export function parseExpression(
  input: string,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): ExprNode {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw dataError(DATA_ERROR_CODES.parse, "expression is empty");
  }
  const tokens = lexOrThrow(input, limits);
  return new Parser(input, tokens, limits).parseTop();
}

/** Non-throwing variant that returns a structured error. */
export function tryParseExpression(
  input: string,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): { readonly ok: true; readonly ast: ExprNode } | { readonly ok: false; readonly error: EngineError } {
  try {
    return { ok: true, ast: parseExpression(input, limits) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: dataError(DATA_ERROR_CODES.parse, message, { expression: input.slice(0, 240) }),
    };
  }
}
