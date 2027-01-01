/**
 * triggers/dsl-lexer.ts — Tokenizer for the trigger condition DSL.
 *
 * Capability 3 (event-triggered agent spawning) lets operators attach a
 * small, safe expression language to trigger rules — `event.payload.severity
 * == "high" and metrics.open_incidents > 3`. This file is the first stage
 * of that language: a hand-written scanner that turns raw source text into
 * the {@link ExprToken} stream consumed by `dsl-parser.ts`.
 *
 * Lexicon (frozen by the platform contract):
 *   - identifiers: `[A-Za-z_$][A-Za-z0-9_.$]*` — dots are EMBEDDED, so
 *     `event.payload.severity` is a single ident token; the parser splits
 *     it into a path. Dotted numeric segments (`tags.1`) are legal.
 *   - strings: single or double quoted with escapes (`\n \t \r \b \f \v \0
 *     \\ \' \" \/` and `\uXXXX`, all COOKED — the token text carries the
 *     cooked value, not the raw source).
 *   - numbers: integers, floats, exponents (`1e3`, `2.5E-2`) and negative
 *     literals (`-5`). A `-` directly before a digit becomes part of a
 *     negative number literal unless the previous token can END a value
 *     (ident/string/number/boolean/null/`)`/`]`), in which case `-` is the
 *     binary subtraction operator.
 *   - `true` / `false` / `null`: dedicated token kinds.
 *   - operators: `== != < <= > >= && || ! + - *` plus the word operator
 *     `in` (an OP token — the parser decides where it is legal).
 *   - `and` / `or` / `not`: lexed as plain IDENT tokens; the parser aliases
 *     them at the right precedence levels.
 *   - punctuation: `( ) [ ] . ,` — there are NO braces in this DSL.
 *   - comments: `#` through end of line.
 *
 * The lexer never throws. Every problem (bad escapes, unterminated strings,
 * stray characters, `12abc` adjacency) is collected as a structured
 * {@link ExprParseError} with a message, a source position and the offending
 * token text, and scanning continues so parsers can report every error in
 * one pass.
 */

import type { ExprParseError, ExprToken, ExprTokenKind } from '../types';

/** -----------------------------------------------------------------------
 * Character classes
 * --------------------------------------------------------------------- */

/** May an identifier START with this character? */
export function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

/** May an identifier CONTINUE this character? Dots are embedded in idents. */
export function isIdentContinue(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '.';
}

/** Is this an ASCII digit? */
export function isDigitChar(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

/** Is this a hexadecimal digit? */
export function isHexDigitChar(ch: string): boolean {
  return isDigitChar(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

/** -----------------------------------------------------------------------
 * Reserved vocabulary
 * --------------------------------------------------------------------- */

/** Word operators that lex as IDENT tokens and the parser aliases. */
export const DSL_RESERVED_WORDS: readonly string[] = ['and', 'or', 'not'] as const;

/** The word comparison operators usable infix AND as calls (`contains(a,b)`). */
export const DSL_COMPARISON_WORDS: readonly string[] = [
  'contains', 'startsWith', 'endsWith', 'matches',
] as const;

/** Symbolic comparison operators (plus `in`, which lexes as an op token). */
export const DSL_COMPARISON_OPS: readonly string[] = [
  '==', '!=', '<', '<=', '>', '>=', 'in',
] as const;

/**
 * Words that may never appear in VALUE position — the parser reports
 * `unexpected operator '<word>' — expected a value` for these.
 */
export const DSL_RESERVED_VALUE_WORDS: readonly string[] = [
  ...DSL_RESERVED_WORDS, 'in', ...DSL_COMPARISON_WORDS,
] as const;

/** Is `text` one of the reserved word operators (`and`/`or`/`not`)? */
export function isReservedWord(text: string): boolean {
  return DSL_RESERVED_WORDS.includes(text);
}

/** Is `text` one of the word comparison operators? */
export function isComparisonWord(text: string): boolean {
  return DSL_COMPARISON_WORDS.includes(text);
}

/**
 * Classify a scanned word into its token kind: `true`/`false` → boolean,
 * `null` → null, `in` → op, everything else → ident. Comparison words and
 * `and`/`or`/`not` stay IDENT tokens; the parser interprets them.
 */
export function classifyWord(text: string): ExprTokenKind {
  if (text === 'true' || text === 'false') return 'boolean';
  if (text === 'null') return 'null';
  if (text === 'in') return 'op';
  return 'ident';
}

/** Human description of a token for parser diagnostics. */
export function describeToken(token: ExprToken | null): string {
  if (token === null) return 'end of input';
  return `'${token.text}'`;
}

/** -----------------------------------------------------------------------
 * Lex results
 * --------------------------------------------------------------------- */

/** Outcome of tokenizing one DSL source string. */
export interface LexResult {
  /** Tokens in source order (frozen array). */
  readonly tokens: readonly ExprToken[];
  /** Structured lexer errors — empty when the source is clean. */
  readonly errors: readonly ExprParseError[];
  /** True when `errors` is empty. */
  readonly ok: boolean;
}

/** -----------------------------------------------------------------------
 * The scanner
 * --------------------------------------------------------------------- */

/**
 * Tokenize a condition DSL source string.
 *
 * Deterministic, allocation-bounded and non-throwing: lexing problems are
 * collected into `errors` and scanning always runs to the end of input so
 * callers can surface every problem at once.
 */
export function lexExpression(source: string): LexResult {
  const tokens: ExprToken[] = [];
  const errors: ExprParseError[] = [];

  /** Character at `offset` from the cursor, or '' past the end. */
  const at = (offset: number): string => {
    const index = pos + offset;
    return index < source.length ? (source[index] as string) : '';
  };

  /** Record a structured error. */
  const fail = (message: string, errorPos: number, tokenText: string | null): void => {
    errors.push({ message, pos: errorPos, tokenText });
  };

  /** Emit one token. */
  const push = (kind: ExprTokenKind, text: string, tokenPos: number): void => {
    tokens.push({ kind, text, pos: tokenPos });
  };

  /**
   * Can the PREVIOUS token end a value? If so, a following `-` must be the
   * binary subtraction operator rather than a negative-number introducer.
   */
  const previousEndsValue = (): boolean => {
    const last = tokens[tokens.length - 1];
    if (last === undefined) return false;
    return last.kind === 'ident' || last.kind === 'string' || last.kind === 'number'
      || last.kind === 'boolean' || last.kind === 'null'
      || last.kind === 'rparen' || last.kind === 'rbracket';
  };

  /** Scan a string literal starting at the current cursor. */
  const scanString = (): void => {
    const startPos = pos;
    const quote = source[startPos] as string;
    pos += 1;
    let cooked = '';
    for (;;) {
      if (pos >= source.length) {
        fail(`unterminated string (missing closing ${quote})`, startPos, quote);
        return;
      }
      const ch = source[pos] as string;
      if (ch === quote) {
        pos += 1;
        break;
      }
      if (ch === '\\') {
        pos += 1;
        if (pos >= source.length) {
          fail('unterminated string (dangling escape)', startPos, quote);
          return;
        }
        const esc = source[pos] as string;
        switch (esc) {
          case 'n': cooked += '\n'; pos += 1; break;
          case 't': cooked += '\t'; pos += 1; break;
          case 'r': cooked += '\r'; pos += 1; break;
          case 'b': cooked += '\b'; pos += 1; break;
          case 'f': cooked += '\f'; pos += 1; break;
          case 'v': cooked += '\v'; pos += 1; break;
          case '0': cooked += '\0'; pos += 1; break;
          case '\\': cooked += '\\'; pos += 1; break;
          case "'": cooked += "'"; pos += 1; break;
          case '"': cooked += '"'; pos += 1; break;
          case '/': cooked += '/'; pos += 1; break;
          case 'u': {
            pos += 1;
            let hex = '';
            let broken = false;
            for (let k = 0; k < 4 && pos < source.length && !broken; k += 1) {
              const digit = source[pos] as string;
              if (!isHexDigitChar(digit)) {
                fail(`invalid hex digit '${digit}' in \\u escape`, startPos, quote);
                broken = true;
                break;
              }
              hex += digit;
              pos += 1;
            }
            if (broken) {
              cooked += '\uFFFD';
              break;
            }
            if (hex.length < 4) {
              fail('incomplete \\u escape (expected 4 hex digits)', startPos, quote);
              cooked += '\uFFFD';
              break;
            }
            cooked += String.fromCharCode(Number.parseInt(hex, 16));
            break;
          }
          case '\n':
          case '\r': {
            fail('escaped newline in string is not supported', startPos, quote);
            pos += 1;
            break;
          }
          default: {
            fail(`unknown escape sequence '\\${esc}'`, startPos, quote);
            cooked += esc;
            pos += 1;
            break;
          }
        }
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        fail(`unescaped newline in string (missing closing ${quote})`, startPos, quote);
        pos += 1;
        return;
      }
      cooked += ch;
      pos += 1;
    }
    push('string', cooked, startPos);
  };

  /** Scan a numeric literal (with optional leading `-` and exponent). */
  const scanNumber = (): void => {
    const startPos = pos;
    if (source[pos] === '-') pos += 1;
    while (pos < source.length && isDigitChar(source[pos] as string)) pos += 1;
    // Fractional part: a '.' only belongs to the number when a digit follows.
    if (source[pos] === '.' && isDigitChar(at(1))) {
      pos += 1;
      while (pos < source.length && isDigitChar(source[pos] as string)) pos += 1;
    }
    // Exponent part: e/E with optional sign and at least one digit.
    const exponent = source[pos];
    if (exponent === 'e' || exponent === 'E') {
      let after = pos + 1;
      if (source[after] === '+' || source[after] === '-') after += 1;
      if (isDigitChar(source[after] ?? '')) {
        pos = after + 1;
        while (pos < source.length && isDigitChar(source[pos] as string)) pos += 1;
      } else {
        // '1e' or '1e+' — the exponent marker is consumed so scanning
        // progresses, and the malformed number is reported.
        fail(`malformed exponent in number '${source.slice(startPos, after)}'`, startPos, source.slice(startPos, pos));
        pos = after;
      }
    }
    const text = source.slice(startPos, pos);
    const next = source[pos] ?? '';
    if (isIdentStart(next) || isDigitChar(next)) {
      fail(`adjacent alphanumeric characters after number '${text}'`, startPos, text);
    }
    push('number', text, startPos);
  };

  /** Scan an identifier / keyword token (dots embedded). */
  const scanIdent = (): void => {
    const startPos = pos;
    while (pos < source.length && isIdentContinue(source[pos] as string)) pos += 1;
    const text = source.slice(startPos, pos);
    push(classifyWord(text), text, startPos);
  };

  let pos = 0;
  while (pos < source.length) {
    const ch = source[pos] as string;

    // Whitespace — skipped entirely.
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      pos += 1;
      continue;
    }

    // Comments: '#' through end of line.
    if (ch === '#') {
      while (pos < source.length && source[pos] !== '\n') pos += 1;
      continue;
    }

    // Strings.
    if (ch === '"' || ch === "'") {
      scanString();
      continue;
    }

    // Negative number literal vs subtraction operator.
    if (ch === '-' && isDigitChar(at(1)) && !previousEndsValue()) {
      scanNumber();
      continue;
    }

    // Numbers.
    if (isDigitChar(ch)) {
      scanNumber();
      continue;
    }

    // Identifiers / keywords.
    if (isIdentStart(ch)) {
      scanIdent();
      continue;
    }

    // Two-character operators first.
    const pair = source.slice(pos, pos + 2);
    if (pair === '==' || pair === '!=' || pair === '<=' || pair === '>=' || pair === '&&' || pair === '||') {
      push('op', pair, pos);
      pos += 2;
      continue;
    }

    // One-character operators and punctuation.
    switch (ch) {
      case '<':
      case '>':
      case '!':
      case '+':
      case '-':
      case '*':
        push('op', ch, pos);
        pos += 1;
        continue;
      case '(':
        push('lparen', ch, pos);
        pos += 1;
        continue;
      case ')':
        push('rparen', ch, pos);
        pos += 1;
        continue;
      case '[':
        push('lbracket', ch, pos);
        pos += 1;
        continue;
      case ']':
        push('rbracket', ch, pos);
        pos += 1;
        continue;
      case '.':
        push('dot', ch, pos);
        pos += 1;
        continue;
      case ',':
        push('comma', ch, pos);
        pos += 1;
        continue;
      case '=':
        fail("unexpected '=' (equality is '==')", pos, '=');
        pos += 1;
        continue;
      case '&':
        fail("unexpected '&' (logical and is '&&')", pos, '&');
        pos += 1;
        continue;
      case '|':
        fail("unexpected '|' (logical or is '||')", pos, '|');
        pos += 1;
        continue;
      case '/':
        fail("unexpected '/' (division is not supported in the condition DSL)", pos, '/');
        pos += 1;
        continue;
      case '{':
        fail("unexpected '{' (braces are not part of the condition DSL)", pos, '{');
        pos += 1;
        continue;
      case '}':
        fail("unexpected '}' (braces are not part of the condition DSL)", pos, '}');
        pos += 1;
        continue;
      default:
        fail(`unexpected character '${ch}'`, pos, ch);
        pos += 1;
        continue;
    }
  }

  return {
    tokens: Object.freeze(tokens),
    errors: Object.freeze(errors),
    ok: errors.length === 0,
  };
}
