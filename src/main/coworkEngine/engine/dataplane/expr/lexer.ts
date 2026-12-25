/**
 * @cowork/engine — dataplane: expression lexer.
 *
 * Tokenizes numbers, quoted strings, identifiers and operators. Keywords are
 * case-insensitive but stay identifier tokens; the parser matches them. Every
 * token carries source offsets so parse errors point at the offending
 * character. The lexer never throws on malformed characters — it emits an
 * `error` token that the parser reports uniformly.
 */

import { dataError, DATA_ERROR_CODES } from "../errors";

/** Token categories. */
export type TokenType = "number" | "string" | "ident" | "op" | "error";

/** One lexed token with source offsets. */
export interface Token {
  readonly type: TokenType;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const TWO_CHAR_OPS: readonly string[] = Object.freeze(["==", "!=", "<=", ">=", "<>", "||"]);
const ONE_CHAR_OPS: readonly string[] = Object.freeze([
  "+",
  "-",
  "*",
  "/",
  "%",
  "(",
  ")",
  ",",
  "=",
  "<",
  ">",
  "&",
  "?",
  ":",
  "!",
]);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_\u00C0-\u024F]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_\u00C0-\u024F]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

/**
 * Lex `input` into a flat token stream. Malformed input yields an `error`
 * token rather than a throw, so the parser owns all error reporting.
 */
export function lex(input: string): readonly Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (ch === undefined) break;

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }

    if (ch === "-" && input[i + 1] === "-") {
      while (i < n && input[i] !== "\n") i++;
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(input[i + 1] ?? ""))) {
      const start = i;
      let sawDot = false;
      let sawExp = false;
      while (i < n) {
        const c = input[i];
        if (c === undefined) break;
        if (isDigit(c)) {
          i++;
        } else if (c === "." && !sawDot && !sawExp) {
          sawDot = true;
          i++;
        } else if (
          (c === "e" || c === "E") &&
          !sawExp &&
          i + 1 < n &&
          (isDigit(input[i + 1] ?? "") ||
            ((input[i + 1] === "+" || input[i + 1] === "-") && isDigit(input[i + 2] ?? "")))
        ) {
          sawExp = true;
          i += 2;
        } else {
          break;
        }
      }
      tokens.push({ type: "number", value: input.slice(start, i), start, end: i });
      continue;
    }

    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      i++;
      let value = "";
      let closed = false;
      while (i < n) {
        const c = input[i];
        if (c === undefined) break;
        if (c === "\\" && i + 1 < n) {
          const esc = input[i + 1];
          switch (esc) {
            case "n":
              value += "\n";
              break;
            case "t":
              value += "\t";
              break;
            case "r":
              value += "\r";
              break;
            case "0":
              value += "\u0000";
              break;
            case "u": {
              const hex = input.slice(i + 2, i + 6);
              if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                value += String.fromCharCode(Number.parseInt(hex, 16));
                i += 4;
              } else {
                value += "u";
              }
              break;
            }
            default:
              value += esc ?? "";
          }
          i += 2;
          continue;
        }
        if (c === quote) {
          if (quote === "'" && input[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        value += c;
        i++;
      }
      if (!closed) {
        tokens.push({
          type: "error",
          value: `unterminated string literal starting at ${String(start)}`,
          start,
          end: i,
        });
        return tokens;
      }
      tokens.push({ type: "string", value, start, end: i });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      let allowDot = true;
      while (i < n) {
        const c = input[i];
        if (c === undefined) break;
        if (isIdentPart(c)) {
          i++;
        } else if (c === "." && allowDot && isIdentStart(input[i + 1] ?? "")) {
          allowDot = false;
          i++;
        } else {
          break;
        }
      }
      tokens.push({ type: "ident", value: input.slice(start, i), start, end: i });
      continue;
    }

    const two = input.slice(i, i + 2);
    if (TWO_CHAR_OPS.includes(two)) {
      tokens.push({ type: "op", value: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPS.includes(ch)) {
      tokens.push({ type: "op", value: ch, start: i, end: i + 1 });
      i++;
      continue;
    }

    tokens.push({
      type: "error",
      value: `unexpected character '${ch}' at offset ${String(i)}`,
      start: i,
      end: i + 1,
    });
    return tokens;
  }

  return tokens;
}

/** Lex and fail fast on the first error token. */
export function lexOrThrow(input: string, limits?: { readonly maxExpressionChars: number }): readonly Token[] {
  if (limits !== undefined && input.length > limits.maxExpressionChars) {
    throw dataError(DATA_ERROR_CODES.parse, "expression exceeds the character budget", {
      length: input.length,
      max: limits.maxExpressionChars,
    });
  }
  const tokens = lex(input);
  const bad = tokens.find((token) => token.type === "error");
  if (bad !== undefined) {
    throw dataError(DATA_ERROR_CODES.parse, `expression lexer error: ${bad.value}`, {
      expression: input.slice(0, 200),
      offset: bad.start,
    });
  }
  return tokens;
}
