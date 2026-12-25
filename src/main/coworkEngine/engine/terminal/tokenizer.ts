// ============================================================================
// TERMINAL COMMAND ENGINE — shell tokenizer (lexer)
// ----------------------------------------------------------------------------
// Real shell lexing for the sandboxed cowork-sh: single quotes (no
// expansion), double quotes ($VAR / ${VAR} / $? expansion + backslash escapes
// for " \ $ `), backticks as literal characters (no command substitution —
// this is a sandbox), backslash escapes, glob characters preserved in words
// (with a quote mask so later expansion stays POSIX-correct), operators
// (| || && ; ;;), redirects (> >> < 2> 2>> 2>&1), IO_NUMBER fd detection,
// word-start # comments, and rejection of trailing backslashes (single-line
// commands only). Errors surface as COMMAND_SYNTAX Results with positions.
// ============================================================================

import { domainError, type DomainError } from '../shared/wireErrors';
import { err, ok, type Result } from './types';

import type { VarExpander } from './types';

// ---------------------------------------------------------------------------
// Token shapes
// ---------------------------------------------------------------------------

export type TokenOperator = '|' | '||' | '&&' | ';' | ';;';
export type RedirectOp = '>' | '>>' | '<' | '2>' | '2>>' | '2>&1';

export interface WordToken {
  readonly type: 'word';
  readonly text: string;
  /** quoteMask[i] === true -> character i was quoted (literal, never a glob wildcard). */
  readonly quoted: readonly boolean[];
  readonly position: number;
}

export interface OperatorToken {
  readonly type: 'operator';
  readonly op: TokenOperator;
  readonly position: number;
}

export interface RedirectToken {
  readonly type: 'redirect';
  readonly fd: 0 | 1 | 2;
  readonly op: RedirectOp;
  readonly position: number;
}

export type Token = WordToken | OperatorToken | RedirectToken;

// ---------------------------------------------------------------------------
// Character classes
// ---------------------------------------------------------------------------

const WHITESPACE = new Set([' ', '\t', '\r']);
const DELIMITERS = new Set(['|', ';', '&', '<', '>', '(', ')', '\n']);
const NAME_START = /[A-Za-z_]/;
const NAME_CHAR = /[A-Za-z0-9_]/;
/** Backslash-escapable characters inside double quotes. */
const DQUOTE_ESCAPABLE = new Set(['"', '\\', '$', '`']);

function syntaxError(message: string, position: number): DomainError {
  return domainError('COMMAND_SYNTAX', `${message} (at character ${position + 1})`, {
    details: { position },
  });
}

// ---------------------------------------------------------------------------
// Word accumulator
// ---------------------------------------------------------------------------

interface WordBuffer {
  chars: string[];
  mask: boolean[];
  open: boolean;
  position: number;
}

function newWord(): WordBuffer {
  return { chars: [], mask: [], open: false, position: -1 };
}

function wordAppend(word: WordBuffer, ch: string, quoted: boolean): void {
  word.chars.push(ch);
  word.mask.push(quoted);
  word.open = true;
}

function wordAppendAll(word: WordBuffer, text: string, quoted: boolean): void {
  for (const ch of text) wordAppend(word, ch, quoted);
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

export interface TokenizeSuccess {
  readonly tokens: Token[];
}

/**
 * Lexes one command line. `expandVar` resolves variable names ($NAME,
 * ${NAME}, $?) — the executor composes the per-session env with $?.
 */
export function tokenize(input: string, expandVar: VarExpander): Result<Token[], DomainError> {
  const tokens: Token[] = [];
  const word = newWord();
  let prevDelimiter = true; // at start of input a '#' begins a comment
  let pos = 0;

  const flushWord = (): void => {
    if (word.open) {
      tokens.push({
        type: 'word',
        text: word.chars.join(''),
        quoted: word.mask,
        position: word.position,
      });
    }
    word.chars = [];
    word.mask = [];
    word.open = false;
    word.position = -1;
  };

  const beginWord = (at: number): void => {
    if (word.position === -1) word.position = at;
  };

  while (pos < input.length) {
    const ch = input[pos];

    // --- whitespace -------------------------------------------------------
    if (WHITESPACE.has(ch)) {
      flushWord();
      prevDelimiter = true;
      pos += 1;
      continue;
    }

    // --- newline acts as a statement separator ----------------------------
    if (ch === '\n') {
      flushWord();
      tokens.push({ type: 'operator', op: ';', position: pos });
      prevDelimiter = true;
      pos += 1;
      continue;
    }

    // --- word-start comment -----------------------------------------------
    if (ch === '#' && !word.open && prevDelimiter) {
      break; // rest of the line is a comment
    }

    // --- IO_NUMBER: digits immediately before < or > become the fd, but
    //     only when the accumulated word consists solely of digits (POSIX
    //     rule 2.10.1). 'foo2>bar' keeps 'foo2' as a word + a fd-1 redirect.
    if (/[0-9]/.test(ch) && pos + 1 < input.length && (input[pos + 1] === '>' || input[pos + 1] === '<')) {
      const allDigits = word.chars.length > 0 && word.chars.every((c) => /^[0-9]$/.test(c));
      if (word.chars.length === 0 || allDigits) {
        const fdNumber = Number.parseInt(`${word.chars.join('')}${ch}`, 10);
        if (fdNumber > 2) {
          return err(syntaxError(`unsupported file descriptor '${fdNumber}'`, pos));
        }
        flushWord();
        const scanned = scanRedirect(input, pos + 1, fdNumber as 0 | 1 | 2);
        if (!scanned.ok) return scanned;
        tokens.push({ type: 'redirect', fd: scanned.value.fd, op: scanned.value.op, position: pos });
        prevDelimiter = true;
        pos += scanned.value.length + 1;
        continue;
      }
      // Non-digit word prefix: the digit is an ordinary word character and
      // the redirect is handled on the next iteration with the default fd.
    }

    // --- control characters: redirects, operators, unsupported constructs -
    if (DELIMITERS.has(ch)) {
      if (ch === '(' || ch === ')') {
        return err(syntaxError(`subshells are not supported (near '${ch}')`, pos));
      }
      flushWord();
      if (ch === '>' || ch === '<') {
        const scanned = scanRedirect(input, pos, ch === '<' ? 0 : 1);
        if (!scanned.ok) return scanned;
        tokens.push({ type: 'redirect', fd: scanned.value.fd, op: scanned.value.op, position: pos });
        prevDelimiter = true;
        pos += scanned.value.length;
        continue;
      }
      const scanned = scanOperator(input, pos);
      if (!scanned.ok) return scanned;
      tokens.push({ type: 'operator', op: scanned.value.op, position: pos });
      prevDelimiter = true;
      pos += scanned.value.length;
      continue;
    }

    // --- single quotes: fully literal --------------------------------------
    if (ch === "'") {
      beginWord(pos);
      pos += 1;
      let closed = false;
      while (pos < input.length) {
        if (input[pos] === "'") {
          closed = true;
          pos += 1;
          break;
        }
        wordAppend(word, input[pos], true);
        pos += 1;
      }
      if (!closed) return err(syntaxError('unterminated single quote', word.position === -1 ? pos : word.position));
      prevDelimiter = false;
      continue;
    }

    // --- double quotes: expansion + limited escapes ------------------------
    if (ch === '"') {
      beginWord(pos);
      pos += 1;
      let closed = false;
      while (pos < input.length) {
        const qc = input[pos];
        if (qc === '"') {
          closed = true;
          pos += 1;
          break;
        }
        if (qc === '\\') {
          const next = pos + 1 < input.length ? input[pos + 1] : undefined;
          if (next === undefined) break; // falls through to "unterminated"
          if (DQUOTE_ESCAPABLE.has(next)) {
            wordAppend(word, next, true);
            pos += 2;
          } else {
            // Backslash is literal before any other character.
            wordAppend(word, '\\', true);
            pos += 1;
          }
          continue;
        }
        if (qc === '$') {
          const expanded = scanExpansion(input, pos, expandVar, true);
          if (!expanded.ok) return expanded;
          wordAppendAll(word, expanded.value.text, true);
          pos += expanded.value.length;
          continue;
        }
        // Backticks are literal characters (no command substitution).
        wordAppend(word, qc, true);
        pos += 1;
      }
      if (!closed) return err(syntaxError('unterminated double quote', word.position === -1 ? pos : word.position));
      prevDelimiter = false;
      continue;
    }

    // --- backslash escape (unquoted) ---------------------------------------
    if (ch === '\\') {
      const next = pos + 1 < input.length ? input[pos + 1] : undefined;
      if (next === undefined) {
        return err(
          syntaxError('trailing backslash: line continuation is not supported (single-line commands only)', pos),
        );
      }
      beginWord(pos);
      wordAppend(word, next, true);
      pos += 2;
      prevDelimiter = false;
      continue;
    }

    // --- variable expansion (unquoted context) -----------------------------
    if (ch === '$') {
      const expanded = scanExpansion(input, pos, expandVar, false);
      if (!expanded.ok) return expanded;
      beginWord(pos);
      wordAppendAll(word, expanded.value.text, false);
      pos += expanded.value.length;
      prevDelimiter = false;
      continue;
    }

    // --- plain word character ----------------------------------------------
    beginWord(pos);
    wordAppend(word, ch, false);
    pos += 1;
    prevDelimiter = false;
  }

  flushWord();
  return ok(tokens);
}

// ---------------------------------------------------------------------------
// Operator / redirect scanning
// ---------------------------------------------------------------------------

function scanOperator(input: string, pos: number): Result<{ op: TokenOperator; length: number }, DomainError> {
  const two = input.slice(pos, pos + 2);
  if (two === '&&') return ok({ op: '&&', length: 2 });
  if (two === '||') return ok({ op: '||', length: 2 });
  if (two === ';;') return ok({ op: ';;', length: 2 });
  if (input[pos] === '|') return ok({ op: '|', length: 1 });
  if (input[pos] === ';') return ok({ op: ';', length: 1 });
  if (input[pos] === '&') {
    return err(syntaxError("syntax error near '&' (background execution is not supported)", pos));
  }
  return err(syntaxError(`syntax error near unexpected token '${input[pos]}'`, pos));
}

function scanRedirect(
  input: string,
  pos: number,
  fd: 0 | 1 | 2,
): Result<{ fd: 0 | 1 | 2; op: RedirectOp; length: number }, DomainError> {
  const first = input[pos];
  if (first === '<') {
    if (fd !== 0) return err(syntaxError(`redirect '<' only supports descriptor 0`, pos));
    return ok({ fd: 0, op: '<', length: 1 });
  }
  // first === '>'
  const append = input[pos + 1] === '>';
  const dupStdout = input[pos + 1] === '&' && input[pos + 2] === '1';
  if (dupStdout) {
    if (fd !== 2) return err(syntaxError("only '2>&1' descriptor duplication is supported", pos));
    return ok({ fd: 2, op: '2>&1', length: 3 });
  }
  if (fd === 0) return err(syntaxError("descriptor 0 cannot be opened for writing", pos));
  if (append) return ok({ fd, op: fd === 2 ? '2>>' : '>>', length: 2 });
  return ok({ fd, op: fd === 2 ? '2>' : '>', length: 1 });
}

// ---------------------------------------------------------------------------
// $VAR / ${VAR} / $? expansion scanning
// ---------------------------------------------------------------------------

function scanExpansion(
  input: string,
  pos: number,
  expandVar: VarExpander,
  inQuotes: boolean,
): Result<{ text: string; length: number }, DomainError> {
  void inQuotes; // expansion behavior is identical; quoting only affects masks
  // input[pos] === '$'
  if (pos + 1 >= input.length) {
    return ok({ text: '$', length: 1 });
  }
  const next = input[pos + 1];
  if (next === '{') {
    const bodyStart = pos + 2;
    let i = bodyStart;
    if (i < input.length && input[i] === '?') i += 1;
    while (i < input.length && NAME_CHAR.test(input[i])) i += 1;
    if (i >= input.length || input[i] !== '}') {
      return err(syntaxError("bad substitution: missing '}' in ${…}", pos));
    }
    if (i === bodyStart) {
      return err(syntaxError('bad substitution: empty ${}', pos));
    }
    const name = input.slice(bodyStart, i);
    return ok({ text: expandVar(name), length: i + 1 - pos });
  }
  if (next === '?') {
    return ok({ text: expandVar('?'), length: 2 });
  }
  if (NAME_START.test(next)) {
    let i = pos + 1;
    while (i < input.length && NAME_CHAR.test(input[i])) i += 1;
    const name = input.slice(pos + 1, i);
    return ok({ text: expandVar(name), length: i - pos });
  }
  // Lone '$' before a non-name character stays literal.
  return ok({ text: '$', length: 1 });
}

// ---------------------------------------------------------------------------
// Convenience: quote-aware glob check re-exported for the executor
// ---------------------------------------------------------------------------

/** True when a word token carries unquoted glob metacharacters. */
export function tokenHasGlob(token: WordToken): boolean {
  for (let i = 0; i < token.text.length; i += 1) {
    if (token.quoted[i] === true) continue;
    if (token.text[i] === '*' || token.text[i] === '?' || token.text[i] === '[') return true;
  }
  return false;
}
