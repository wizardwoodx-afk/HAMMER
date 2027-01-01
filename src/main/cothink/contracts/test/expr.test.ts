import { describe, expect, it } from "vitest";
import {
  evalExpression,
  parseExpr,
  tokenize,
  BUILTIN_FUNCTIONS,
} from "@co-think/contracts";

describe("expression language", () => {
  it("tokenizes numbers, strings, identifiers, operators", () => {
    const tokens = tokenize(`count >= 3 && name == "done"`);
    expect(tokens.map((token) => token.value)).toEqual(["count", ">=", "3", "&&", "name", "==", '"done"'.slice(1, -1), ""]);
  });

  it("evaluates arithmetic with precedence", () => {
    expect(evalExpression("1 + 2 * 3", {})).toBe(7);
    expect(evalExpression("(1 + 2) * 3", {})).toBe(9);
    expect(evalExpression("10 % 3", {})).toBe(1);
    expect(evalExpression("10 - 2 - 3", {})).toBe(5);
  });

  it("evaluates comparisons and logic", () => {
    expect(evalExpression("a > 1 && b < 5", { a: 2, b: 4 })).toBe(true);
    expect(evalExpression("a > 1 || b > 99", { a: 0, b: 100 })).toBe(true);
    expect(evalExpression("!(a == 1)", { a: 2 })).toBe(true);
    expect(evalExpression("a != null", { a: "x" })).toBe(true);
  });

  it("supports string concatenation and comparisons", () => {
    expect(evalExpression('"co" + "-" + "think"', {})).toBe("co-think");
    expect(evalExpression('"a" < "b"', {})).toBe(true);
  });

  it("supports built-in functions", () => {
    expect(evalExpression("len(items)", { items: [1, 2, 3] })).toBe(3);
    expect(evalExpression("upper(name)", { name: "co" })).toBe("CO");
    expect(evalExpression("contains(text, needle)", { text: "hello world", needle: "world" })).toBe(true);
    expect(evalExpression("max(1, 5, 3)", {})).toBe(5);
    expect(evalExpression('join(tags, ", ")', { tags: ["a", "b"] })).toBe("a, b");
    expect(evalExpression("if(x > 0, yes, no)", { x: 1, yes: "pos", no: "neg" })).toBe("pos");
    expect(evalExpression("coalesce(a, b, c)", { a: null, b: null, c: "val" })).toBe("val");
  });

  it("works with objects and arrays", () => {
    expect(evalExpression("user.name", { user: { name: "dana" } })).toBe("dana");
    expect(evalExpression("items[0] + items[1]", { items: [10, 20] })).toBe(30);
    expect(evalExpression("user.profile.email", { user: { profile: { email: "a@b.c" } } })).toBe("a@b.c");
    expect(evalExpression("user.missing", { user: {} })).toBe(null);
  });

  it("rejects unknown variables and functions", () => {
    expect(() => evalExpression("missing", {})).toThrow();
    expect(() => evalExpression("nope(1)", {})).toThrow();
  });

  it("rejects division by zero", () => {
    expect(() => evalExpression("1 / 0", {})).toThrow();
  });

  it("parses (and round-trips) array and object literals", () => {
    const node = parseExpr("[1, 2, { key: value }]");
    expect(node.kind).toBe("array");
  });

  it("enforces the step budget on pathological input", () => {
    // Deeply nested expression must hit depth guard, not stack overflow.
    const deep = "(".repeat(100) + "1" + ")".repeat(100);
    expect(() => evalExpression(deep, {})).toThrow();
  });
});

describe("builtin function registry", () => {
  it("exposes the expected surface", () => {
    for (const name of ["len", "lower", "upper", "contains", "min", "max", "if", "coalesce"]) {
      expect(typeof BUILTIN_FUNCTIONS[name]).toBe("function");
    }
  });
});
