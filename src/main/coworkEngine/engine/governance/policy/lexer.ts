// Policy DSL — lexer: source text → positioned tokens.
/**
 * The policy DSL lexer.
 *
 * Tokenizes policy source into `{kind, value, line, col}` tokens with exact
 * 1-based positions. The lexer is deliberately strict: every malformed input
 * is rejected with a {@link PolicyError} carrying the position and a source
 * excerpt — policy text is authored by humans, reviewed in diffs, and stored
 * in the policy store, so parse failures must be diagnosable from the error
 * alone.
 *
 * Token vocabulary:
 * - **Keywords** (kind `"keyword"`): `policy version scope org workspace
 *   permit forbid consult when and or not in matches inside outside has
 *   exists true false null`. Keywords are reserved — they cannot be used as
 *   policy names or bare attribute words.
 * - **Identifiers** (kind `"ident"`): `[A-Za-z_][A-Za-z0-9_]*` optionally
 *   followed by dotted segments, `[index]` parts, and `:`/`-` separated
 *   segments, e.g. `tool`, `workspace.root`, `args.items[0].id`,
 *   `auto:run_01H…:fs.write` — the whole path/name is ONE token. `:` and `-`
 *   may only appear as separators (never as the first character), so `1-a`
 *   still fails to lex and `-x` is never an identifier.
 * - **Strings** (kind `"string"`): `'...'` or `"..."` with escapes
 *   `\n \t \r \" \' \\`; raw newlines inside strings are rejected
 *   (unterminated-string error); unknown escapes are rejected.
 * - **Numbers** (kind `"number"`): non-negative integers and decimals
 *   (`123`, `1.5`); no exponent, no sign — the grammar has no unary minus.
 * - **Operators** (kind `"op"`): `== != ( ) { } [ ] ; . ,`
 *   A single `=` is rejected with a hint toward `==` (the most common typo).
 * - **Comments**: `// ...` to end of line and C-style block comments
 *   (non-nesting; unterminated blocks are rejected). Comments are skipped
 *   and never produce tokens.
 *
 * Rejected inputs (each throws `PolicyError` with code `policy.lex`):
 * 1. unterminated string — newline or EOF before the closing quote;
 * 2. unknown escape sequence (e.g. `\x`, `\0`);
 * 3. raw control characters (other than tab/newline/carriage-return) in source;
 * 4. a single `=` (did you mean `==`?);
 * 5. a bare `!` (did you mean `!=`?);
 * 6. any character outside the vocabulary (`@ # $ % ^ & * - + | : ? < > / \` …);
 * 7. unterminated block comment;
 * 8. a number immediately followed by a letter (`123abc`) — the lexer stops
 *    at `123` and the parser then rejects the identifier that follows.
 */

import { PolicyError } from "../../shared/errors";

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** Token kinds produced by the lexer. */
export type TokenKind = "keyword" | "ident" | "string" | "number" | "op" | "eof";

/** One lexed token with its 1-based source position. */
export interface Token {
  kind: TokenKind;
  /** Raw token text (string literals are UNESCAPED into `value`). */
  value: string;
  line: number;
  col: number;
}

/**
 * The reserved-word set. `workspace` is both a keyword (in
 * `scope workspace` and `inside workspace`) and the prefix of dotted
 * attributes (`workspace.root`) — the lexer absorbs dots into identifiers,
 * so `workspace.root` lexes as one IDENT while bare `workspace` lexes as the
 * keyword. Same story for `args.foo` vs a hypothetical bare `args` use.
 */
export const KEYWORDS: readonly string[] = [
  "policy",
  "version",
  "scope",
  "org",
  "workspace",
  "permit",
  "forbid",
  "consult",
  "when",
  "and",
  "or",
  "not",
  "in",
  "matches",
  "inside",
  "outside",
  "has",
  "exists",
  "true",
  "false",
  "null",
];

/** The set of multi-char / single-char operators, longest-first for matching. */
export const OPERATORS: readonly string[] = ["==", "!=", "(", ")", "{", "}", "[", "]", ";", ".", ","];

// ---------------------------------------------------------------------------
// Excerpt formatting (shared with the parser for consistent error reports)
// ---------------------------------------------------------------------------

/** Maximum characters of source line included in an error excerpt. */
const EXCERPT_MAX_CHARS = 120;

/**
 * Build a caret excerpt of the offending source line for error messages.
 *
 * @param source - full policy source text
 * @param line - 1-based line number
 * @param col - 1-based column number
 * @returns e.g. `permit (tool ==\n                     ^ here`
 */
export function formatExcerpt(source: string, line: number, col: number): string {
  const lines = source.split("\n");
  const raw = lines[line - 1] ?? "";
  const clipped = raw.length > EXCERPT_MAX_CHARS ? `${raw.slice(0, EXCERPT_MAX_CHARS)}…` : raw;
  const colClamped = Math.max(1, Math.min(col, clipped.length + 1));
  const caret = " ".repeat(colClamped - 1) + "^";
  return `${clipped}\n${caret}`;
}

/**
 * Raise a lex error with position and excerpt.
 *
 * @param source - full source text (for the excerpt)
 * @param line - 1-based line
 * @param col - 1-based column
 * @param message - human-readable description
 * @param details - extra structured context
 * @returns never — always throws
 */
function lexError(source: string, line: number, col: number, message: string, details: Record<string, unknown> = {}): never {
  throw new PolicyError(
    "policy.lex",
    `Lex error at line ${line}, col ${col}: ${message}`,
    { line, col, excerpt: formatExcerpt(source, line, col), ...details },
  );
}

// ---------------------------------------------------------------------------
// Character classification helpers (charCode loops — no per-char regex allocs)
// ---------------------------------------------------------------------------

/** True for [A-Za-z_]. */
function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

/** True for [A-Za-z0-9_]. */
function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

/** True for [0-9]. */
function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/** True for horizontal/vertical whitespace the lexer tolerates. */
function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 11 || code === 12;
}

// ---------------------------------------------------------------------------
// The lexer
// ---------------------------------------------------------------------------

/**
 * Tokenize policy source.
 *
 * @param source - full policy DSL text (UTF-16 string; a leading BOM is skipped)
 * @returns the token stream, terminated by a single `eof` token
 * @throws {PolicyError} with code `"policy.lex"` on any malformed input
 * @example
 * ```ts
 * const toks = tokenize('policy demo version 1 scope org { permit (tool == "fs.read"); }');
 * // [keyword "policy", ident "demo", keyword "version", number "1", …, eof]
 * ```
 */
export function tokenize(source: string): Token[] {
  // SAFETY: strip a leading BOM (U+FEFF) defensively — it is invisible in
  // editors but would lex as an unexpected character.
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;

  /** Advance one charCode, maintaining line/col. */
  const advance = (): number => {
    const code = text.charCodeAt(i);
    i += 1;
    if (code === 10) {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    return code;
  };

  /** Peek at the charCode at offset `ahead` without advancing. */
  const peek = (ahead = 0): number => text.charCodeAt(i + ahead);

  /** Record a token that spans from (startLine, startCol) to the cursor. */
  const push = (kind: TokenKind, value: string, startLine: number, startCol: number): void => {
    tokens.push({ kind, value, line: startLine, col: startCol });
  };

  scan: while (i < text.length) {
    const startLine = line;
    const startCol = col;
    const code = peek();

    // -- whitespace ---------------------------------------------------------
    if (isSpace(code)) {
      advance();
      continue;
    }
    // Newlines: \n, \r\n, and lone \r all end the current line.
    if (code === 13 || code === 10) {
      if (code === 13 && peek(1) === 10) advance();
      advance();
      continue;
    }

    // -- comments -------------------------------------------------------------
    if (code === 47 && peek(1) === 47) {
      // `// …` to end of line.
      advance();
      advance();
      while (i < text.length) {
        const c = peek();
        if (c === 10 || c === 13) continue scan;
        advance();
      }
      continue;
    }
    if (code === 47 && peek(1) === 42) {
      // `/* … */` block comment, non-nesting, may span lines.
      advance();
      advance();
      let closed = false;
      while (i < text.length) {
        if (peek() === 42 && peek(1) === 47) {
          advance();
          advance();
          closed = true;
          break;
        }
        const c = advance();
        if (c !== 10 && c !== 13 && c !== 9 && (c < 32 || c === 127)) {
          lexError(text, line, col, `control character U+${c.toString(16).padStart(4, "0")} inside block comment`);
        }
      }
      if (!closed) lexError(text, startLine, startCol, "unterminated block comment (missing `*/`)");
      continue;
    }

    // -- identifiers and keywords ---------------------------------------------
    if (isIdentStart(code)) {
      let value = "";
      // Leading word.
      while (i < text.length && isIdentPart(peek())) value += String.fromCharCode(advance());
      // Tail segments — all absorbed into ONE token so dotted/indexed
      // attribute paths (`args.items[0].id`) and generated policy names
      // (`auto:run_01H…:fs.write`) are single IDENTs:
      //   `.word`  — dotted path segment
      //   `[123]`  — array index segment
      //   `:word` / `-word` — name separator segments (never at token start)
      for (;;) {
        if (peek() === 46 /* '.' */ && isIdentPart(peek(1))) {
          value += String.fromCharCode(advance());
          while (i < text.length && isIdentPart(peek())) value += String.fromCharCode(advance());
          continue;
        }
        if (peek() === 91 /* '[' */ && isDigit(peek(1))) {
          // Absorb `[digits]` — but reject malformed `[1a]` and unclosed.
          advance();
          let digits = "";
          while (i < text.length && isDigit(peek())) digits += String.fromCharCode(advance());
          if (peek() !== 93) {
            lexError(text, line, col, "malformed index — expected `]` after digits in attribute path");
          }
          advance();
          value += `[${digits}]`;
          continue;
        }
        if ((peek() === 58 /* ':' */ || peek() === 45 /* '-' */) && isIdentStart(peek(1))) {
          value += String.fromCharCode(advance());
          while (i < text.length && isIdentPart(peek())) value += String.fromCharCode(advance());
          continue;
        }
        break;
      }
      const kind: TokenKind = KEYWORDS.includes(value) ? "keyword" : "ident";
      push(kind, value, startLine, startCol);
      continue;
    }

    // -- numbers ----------------------------------------------------------------
    if (isDigit(code)) {
      let value = "";
      while (i < text.length && isDigit(peek())) value += String.fromCharCode(advance());
      if (peek() === 46 /* '.' */ && isDigit(peek(1))) {
        value += String.fromCharCode(advance());
        while (i < text.length && isDigit(peek())) value += String.fromCharCode(advance());
      }
      if (i < text.length && (isIdentStart(peek()) || peek() === 46)) {
        lexError(text, line, col, `malformed number \`${value}\` — trailing characters (no exponent or sign is supported)`, { got: value });
      }
      push("number", value, startLine, startCol);
      continue;
    }

    // -- strings -----------------------------------------------------------------
    if (code === 34 /* '"' */ || code === 39 /* '\'' */) {
      const quote = String.fromCharCode(code);
      advance();
      let value = "";
      for (;;) {
        if (i >= text.length) {
          lexError(text, startLine, startCol, `unterminated string — expected closing ${quote}`);
        }
        const c = peek();
        if (c === 10 || c === 13) {
          lexError(text, line, col, `unterminated string — newline before closing ${quote} (escape as \\n instead)`);
        }
        if (c === 92 /* '\\' */) {
          advance();
          if (i >= text.length) lexError(text, startLine, startCol, "unterminated string after backslash");
          const esc = peek();
          switch (esc) {
            case 110:
              value += "\n";
              break; // \n
            case 116:
              value += "\t";
              break; // \t
            case 114:
              value += "\r";
              break; // \r (defensive; generated text only)
            case 34:
              value += '"';
              break; // \"
            case 39:
              value += "'";
              break; // \'
            case 92:
              value += "\\";
              break; // \\
            default:
              lexError(text, line, col, `unknown escape sequence \\${String.fromCharCode(esc)} (supported: \\n \\t \\r \\" \\' \\\\)`);
          }
          advance();
          continue;
        }
        if (c < 32 && c !== 9) {
          lexError(text, line, col, `control character U+${c.toString(16).padStart(4, "0")} in string literal — use an escape`);
        }
        if (c === code) {
          advance();
          push("string", value, startLine, startCol);
          break;
        }
        value += String.fromCharCode(advance());
      }
      continue;
    }

    // -- operators ------------------------------------------------------------
    if (code === 61 /* '=' */) {
      advance();
      if (peek() === 61) {
        advance();
        push("op", "==", startLine, startCol);
      } else {
        lexError(text, startLine, startCol, "single `=` is not an operator — did you mean `==`?");
      }
      continue;
    }
    if (code === 33 /* '!' */) {
      advance();
      if (peek() === 61) {
        advance();
        push("op", "!=", startLine, startCol);
      } else {
        lexError(text, startLine, startCol, "bare `!` is not an operator — did you mean `!=`? (negation is `not`)");
      }
      continue;
    }
    const two = text.slice(i, i + 2);
    if (OPERATORS.includes(two)) {
      advance();
      advance();
      push("op", two, startLine, startCol);
      continue;
    }
    const one = String.fromCharCode(code);
    if (OPERATORS.includes(one)) {
      advance();
      push("op", one, startLine, startCol);
      continue;
    }

    // -- anything else ----------------------------------------------------------
    lexError(text, line, col, `unexpected character ${JSON.stringify(one)} (U+${code.toString(16).padStart(4, "0")})`, { got: one });
  }

  tokens.push({ kind: "eof", value: "", line, col });
  return tokens;
}

// ---------------------------------------------------------------------------
// DSL string escaping (for GENERATED policy source — used by the gate)
// ---------------------------------------------------------------------------

/**
 * Escape a string into a valid double-quoted DSL literal.
 *
 * Used by the permission gate when materializing user-approved
 * "allow always" rules into policy source: the generated text must survive a
 * re-parse byte-for-byte, so every escapable character is escaped and
 * control characters are dropped (they are rejected by the lexer anyway).
 *
 * @param value - raw string (e.g. a workspace path or binary name)
 * @returns a quoted DSL literal, e.g. `"/home/me/proj"`
 */
export function escapeDslString(value: string): string {
  let out = '"';
  for (const ch of value) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "'":
        out += "\\'";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\t":
        out += "\\t";
        break;
      case "\r":
        out += "\\r";
        break;
      default: {
        const code = ch.codePointAt(0) ?? 0;
        if (code >= 32 && code !== 127) out += ch;
        break; // drop C0/C1/DEL — unlexable in string literals
      }
    }
  }
  return `${out}"`;
}

/**
 * Escape a literal for use as a `matches` regex BODY (full-match anchored by
 * the evaluator): regex metacharacters are backslash-escaped so hostnames and
 * path prefixes match literally.
 *
 * @param literal - raw text intended to match literally
 * @returns regex source with metacharacters escaped
 * @example
 * ```ts
 * escapeRegexLiteral("api.z.ai"); // "api\\.z\\.ai"
 * ```
 */
export function escapeRegexLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
