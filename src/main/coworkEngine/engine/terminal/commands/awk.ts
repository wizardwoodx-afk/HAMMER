// ============================================================================
// TERMINAL COMMAND ENGINE — awk (little-language record processor)
// ----------------------------------------------------------------------------
// A real awk-subset interpreter: hand-written tokenizer + recursive-descent
// parser (items -> statements -> expressions with full awk precedence) plus a
// tree-walking runtime. Supported language surface:
//   - -F field separator (single char or regex), -v var=value (repeatable)
//   - BEGIN {} / END {} blocks, /regex/ patterns, expression patterns
//     (truthiness -> default action prints $0), bare { action } blocks
//   - $0 / $1..$N field reads AND writes (writes rebuild $0 with OFS),
//     NF assignment, associative arrays (arr[k]), for (k in arr), delete
//   - assignments incl. compound (= += -= *= /= %= ^=) and ++/--
//   - print [expr-list], printf fmt,args (%c %d %i %e %E %f %g %G %o %s %u
//     %x %X %% with flags/width/precision), string concatenation
//   - arithmetic + - * / % ^, comparisons, ~ / !~ regex matching, && || ! ?:
//   - if/else, while, do-while, for (;;), next, exit [code], break, continue
//   - built-ins: length substr index split tolower toupper sub gsub match
//     sprintf; built-in vars NR NF FNR FS OFS ORS RS FILENAME RSTART RLENGTH
// Sandboxed by design: system()/getline/|pipes/print-redirection are rejected
// by the tokenizer/parser with actionable messages. Semantic caps: 50,000
// input records and a 5s op budget checked per record and per loop iteration
// (violations abort with a usage-style error, exit 2).
// ============================================================================

import { parseArgs } from '../args';
import { resolvePath } from '../paths';
import { decodeUtf8, looksBinary, splitLines } from '../text';
import type { CommandSpec } from '../types';

// ---------------------------------------------------------------------------
// Values & coercions
// ---------------------------------------------------------------------------

/** awk values are numbers or strings; uninitialized reads yield ''. */
type AwkVal = number | string;
type AwkLValue =
  | { kind: 'var'; name: string }
  | { kind: 'field'; index: AwkExpr }
  | { kind: 'arrayGet'; array: string; index: AwkExpr };

const NUMERIC_STRING = /^\s*[+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)\s*/;

/** True when a string is entirely a numeric literal (strnum test). */
function looksNumeric(text: string): boolean {
  const m = NUMERIC_STRING.exec(text);
  return m !== null && m[0].trim().length === text.trim().length && text.trim().length > 0;
}

function toNum(v: AwkVal): number {
  if (typeof v === 'number') return v;
  const m = NUMERIC_STRING.exec(v);
  return m === null || m[0].trim().length === 0 ? 0 : Number.parseFloat(m[0]);
}

/** %g with the given significant-digit budget (trailing zeros trimmed). */
function formatG(n: number, prec: number): string {
  if (n === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(n)));
  if (exp < -4 || exp >= prec) {
    return n
      .toExponential(prec - 1)
      .replace(/\.?0+e/, 'e')
      .replace('e+', 'e+');
  }
  return n
    .toFixed(Math.max(0, prec - 1 - exp))
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
}

function toStr(v: AwkVal): string {
  if (typeof v === 'string') return v;
  if (Number.isInteger(v) && Math.abs(v) < 1e16) return String(v);
  if (Number.isNaN(v)) return 'nan';
  if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
  return formatG(v, 6);
}

/** POSIX truthiness: numeric zero / "0" / "" are false, all else true. */
function truthy(v: AwkVal): boolean {
  if (typeof v === 'number') return v !== 0;
  const trimmed = v.trim();
  if (trimmed.length === 0) return false;
  if (looksNumeric(v)) return toNum(v) !== 0;
  return true;
}

/** Comparison: numeric when both sides are numeric-ish, else lexical. */
function compareVals(a: AwkVal, b: AwkVal): number {
  const aNum = typeof a === 'number' || looksNumeric(a);
  const bNum = typeof b === 'number' || looksNumeric(b);
  if (aNum && bNum) {
    const delta = toNum(a) - toNum(b);
    return delta < 0 ? -1 : delta > 0 ? 1 : 0;
  }
  const sa = toStr(a);
  const sb = toStr(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Errors & control-flow signals
// ---------------------------------------------------------------------------

/** Fatal program error (bad regex, division by zero, ...) — exit 2. */
class AwkProgramError extends Error {}

/** Control signals thrown by next/break/continue/exit. */
class AwkControl {
  constructor(
    readonly kind: 'next' | 'break' | 'continue' | 'exit',
    readonly code: number,
  ) {}
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

interface AwkToken {
  readonly kind: 'num' | 'str' | 'regex' | 'ident' | 'op' | 'eof';
  readonly text: string;
  readonly value?: AwkVal; // num -> number, str -> unescaped text, regex -> body
  readonly pos: number;
}

const AWK_KEYWORDS = new Set([
  'BEGIN', 'END', 'function', 'if', 'else', 'while', 'for', 'do', 'break',
  'continue', 'next', 'exit', 'in', 'delete', 'return', 'print', 'printf',
  'getline', 'system', 'close',
]);
const OPS_TWO = ['&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '^=', '!~', '++', '--'];
const OPS_ONE = ['+', '-', '*', '/', '%', '^', '=', '<', '>', '~', '!', '(', ')', '{', '}', '[', ']', ',', ';', '?', ':', '$'];
const BLOCKED_BUILTINS = new Set(['system', 'close', 'fflush', 'getline']);

function tokenizeAwk(src: string): { tokens: AwkToken[] } | { error: string } {
  const tokens: AwkToken[] = [];
  let i = 0;

  const last = (): AwkToken | null => tokens[tokens.length - 1] ?? null;
  /** A '/' starts a regex unless the previous token can end an operand. */
  const regexAllowed = (): boolean => {
    const t = last();
    if (t === null) return true;
    if (t.kind === 'num' || t.kind === 'str' || t.kind === 'regex') return false;
    if (t.kind === 'op') return t.text !== ')' && t.text !== ']' && t.text !== '++' && t.text !== '--';
    return AWK_KEYWORDS.has(t.text); // after `print`, `return`, ... an operand begins
  };

  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '#' ) {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '\\' && src[i + 1] === '\n') {
      i += 2;
      continue;
    }

    // string literal
    if (ch === '"') {
      const start = i;
      let body = '';
      i += 1;
      let closed = false;
      while (i < src.length) {
        const c = src[i];
        if (c === '"') {
          closed = true;
          i += 1;
          break;
        }
        if (c === '\\' && i + 1 < src.length) {
          const n = src[i + 1];
          if (n === 'n') body += '\n';
          else if (n === 't') body += '\t';
          else if (n === 'r') body += '\r';
          else if (n === 'b') body += '\b';
          else if (n === 'f') body += '\f';
          else if (n === 'v') body += '\v';
          else if (n === 'a') body += 'a';
          else body += n; // \" \\ \/ and any other escape keep the bare char
          i += 2;
          continue;
        }
        body += c;
        i += 1;
      }
      if (!closed) return { error: `unterminated string starting at character ${start + 1}` };
      tokens.push({ kind: 'str', text: body, value: body, pos: start });
      continue;
    }

    // number literal
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const start = i;
      while (i < src.length && /[0-9]/.test(src[i])) i += 1;
      if (src[i] === '.') {
        i += 1;
        while (i < src.length && /[0-9]/.test(src[i])) i += 1;
      }
      if (src[i] === 'e' || src[i] === 'E') {
        let j = i + 1;
        if (src[j] === '+' || src[j] === '-') j += 1;
        if (/[0-9]/.test(src[j] ?? '')) {
          i = j;
          while (i < src.length && /[0-9]/.test(src[i])) i += 1;
        }
      }
      const text = src.slice(start, i);
      tokens.push({ kind: 'num', text, value: Number.parseFloat(text), pos: start });
      continue;
    }

    // identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) i += 1;
      tokens.push({ kind: 'ident', text: src.slice(start, i), pos: start });
      continue;
    }

    // regex literal (only in operand position — else it is division)
    if (ch === '/' && regexAllowed()) {
      const start = i;
      let body = '';
      i += 1;
      let closed = false;
      while (i < src.length) {
        const c = src[i];
        if (c === '\\') {
          body += c + (src[i + 1] ?? '');
          i += 2;
          continue;
        }
        if (c === '/') {
          closed = true;
          i += 1;
          break;
        }
        if (c === '\n') break;
        body += c;
        i += 1;
      }
      if (!closed) return { error: `unterminated regex starting at character ${start + 1}` };
      tokens.push({ kind: 'regex', text: body, value: body, pos: start });
      continue;
    }

    if (ch === '>' && src[i + 1] === '>') {
      return { error: `'>>' inside an awk program is not supported — use shell redirection on the awk command instead` };
    }
    if (ch === '|') {
      return { error: `pipes inside awk programs are disabled in the sandbox (getline/system are unavailable)` };
    }

    const two = src.slice(i, i + 2);
    if (OPS_TWO.includes(two)) {
      tokens.push({ kind: 'op', text: two, pos: i });
      i += 2;
      continue;
    }
    if (OPS_ONE.includes(ch)) {
      tokens.push({ kind: 'op', text: ch, pos: i });
      i += 1;
      continue;
    }

    return { error: `unexpected character '${ch}' at ${i + 1}` };
  }

  tokens.push({ kind: 'eof', text: '', pos: src.length });
  return { tokens };
}

// ---------------------------------------------------------------------------
// AST
// ---------------------------------------------------------------------------

type AwkPattern =
  | { kind: 'regex'; regex: RegExp }
  | { kind: 'expr'; expr: AwkExpr }
  | { kind: 'always' };

interface AwkItem {
  readonly kind: 'begin' | 'end' | 'main';
  readonly pattern: AwkPattern; // begin/end use 'always'
  readonly body: readonly AwkStmt[] | null; // null = default print action
}

type AwkStmt =
  | { kind: 'print'; args: readonly AwkExpr[] }
  | { kind: 'printf'; args: readonly AwkExpr[] }
  | { kind: 'expr'; expr: AwkExpr }
  | { kind: 'if'; cond: AwkExpr; thenStmt: AwkStmt; elseStmt: AwkStmt | null }
  | { kind: 'while'; cond: AwkExpr; body: AwkStmt }
  | { kind: 'do'; body: AwkStmt; cond: AwkExpr }
  | { kind: 'for'; init: AwkStmt | null; cond: AwkExpr | null; step: AwkStmt | null; body: AwkStmt }
  | { kind: 'forin'; name: string; array: string; body: AwkStmt }
  | { kind: 'block'; body: readonly AwkStmt[] }
  | { kind: 'next' }
  | { kind: 'exit'; code: AwkExpr | null }
  | { kind: 'break' }
  | { kind: 'continue' }
  | { kind: 'delete'; array: string; index: AwkExpr };

type AwkExpr =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'regex'; regex: RegExp }
  | { kind: 'field'; index: AwkExpr }
  | { kind: 'var'; name: string }
  | { kind: 'arrayGet'; array: string; index: AwkExpr }
  | { kind: 'in'; needle: AwkExpr; array: string }
  | { kind: 'assign'; target: AwkLValue; op: string; value: AwkExpr }
  | { kind: 'ternary'; cond: AwkExpr; thenExpr: AwkExpr; elseExpr: AwkExpr }
  | { kind: 'binary'; op: string; left: AwkExpr; right: AwkExpr }
  | { kind: 'unary'; op: string; operand: AwkExpr }
  | { kind: 'incdec'; op: '++' | '--'; target: AwkLValue; prefix: boolean }
  | { kind: 'call'; name: string; args: readonly AwkExpr[] };

// ---------------------------------------------------------------------------
// Parser (recursive descent: items -> statements -> expressions)
// ---------------------------------------------------------------------------

const BUILTIN_FUNCS = new Set([
  'length', 'substr', 'index', 'split', 'tolower', 'toupper', 'sub', 'gsub',
  'match', 'sprintf',
]);

class AwkParser {
  private readonly toks: readonly AwkToken[];
  private i = 0;

  constructor(tokens: readonly AwkToken[]) {
    this.toks = tokens;
  }

  private peek(): AwkToken {
    return this.toks[this.i];
  }

  private next(): AwkToken {
    return this.toks[this.i++];
  }

  private atOp(text: string): boolean {
    const t = this.peek();
    return t.kind === 'op' && t.text === text;
  }

  private atIdent(text: string): boolean {
    const t = this.peek();
    return t.kind === 'ident' && t.text === text;
  }

  private eatOp(text: string): boolean {
    if (this.atOp(text)) {
      this.i += 1;
      return true;
    }
    return false;
  }

  private expectOp(text: string, what: string): void {
    if (!this.eatOp(text)) this.fail(`expected '${text}' ${what}`);
  }

  private fail(message: string): never {
    const t = this.peek();
    const where = t.kind === 'eof' ? 'end of program' : `'${t.text}' at character ${t.pos + 1}`;
    throw new AwkProgramError(`syntax error near ${where}: ${message}`);
  }

  private compileRegex(body: string, pos: number): RegExp {
    try {
      return new RegExp(body);
    } catch (thrown) {
      const detail = thrown instanceof Error ? thrown.message : String(thrown);
      throw new AwkProgramError(`invalid regular expression /${body}/ (at character ${pos + 1}): ${detail}`);
    }
  }

  // --- program items ------------------------------------------------------

  parseProgram(): AwkItem[] {
    const items: AwkItem[] = [];
    while (this.peek().kind !== 'eof') {
      if (this.atIdent('BEGIN')) {
        this.next();
        items.push({ kind: 'begin', pattern: { kind: 'always' }, body: this.parseBlock() });
      } else if (this.atIdent('END')) {
        this.next();
        items.push({ kind: 'end', pattern: { kind: 'always' }, body: this.parseBlock() });
      } else if (this.atOp('{')) {
        items.push({ kind: 'main', pattern: { kind: 'always' }, body: this.parseBlock() });
      } else {
        const pattern = this.parsePattern();
        if (this.atOp(',')) this.fail('pattern ranges (pat1,pat2) are not supported by this awk subset');
        const body = this.atOp('{') ? this.parseBlock() : null; // pattern-only -> print $0
        items.push({ kind: 'main', pattern, body });
      }
      this.eatOp(';');
    }
    if (items.length === 0) throw new AwkProgramError('empty program');
    return items;
  }

  private parsePattern(): AwkPattern {
    const t = this.peek();
    if (t.kind === 'regex') {
      this.next();
      return { kind: 'regex', regex: this.compileRegex(t.text, t.pos) };
    }
    if (this.atOp('(')) {
      this.next();
      const expr = this.parseExpr();
      this.expectOp(')', 'to close the pattern expression');
      return { kind: 'expr', expr };
    }
    return { kind: 'expr', expr: this.parseExpr() };
  }

  private parseBlock(): AwkStmt[] {
    this.expectOp('{', 'to open an action block');
    const body: AwkStmt[] = [];
    while (!this.atOp('}')) {
      if (this.peek().kind === 'eof') this.fail("expected '}' to close the action block");
      body.push(this.parseStmt());
      this.eatOp(';');
    }
    this.next();
    return body;
  }

  // --- statements ---------------------------------------------------------

  private parseStmt(): AwkStmt {
    const t = this.peek();
    if (t.kind === 'ident') {
      switch (t.text) {
        case 'if': {
          this.next();
          this.expectOp('(', "after 'if'");
          const cond = this.parseExpr();
          this.expectOp(')', 'to close the if condition');
          const thenStmt = this.parseStmt();
          let elseStmt: AwkStmt | null = null;
          this.eatOp(';'); // `if (c) print "x"; else ...` — the ';' belongs to the if
          if (this.atIdent('else')) {
            this.next();
            elseStmt = this.parseStmt();
          }
          return { kind: 'if', cond, thenStmt, elseStmt };
        }
        case 'while': {
          this.next();
          this.expectOp('(', "after 'while'");
          const cond = this.parseExpr();
          this.expectOp(')', 'to close the while condition');
          return { kind: 'while', cond, body: this.parseStmt() };
        }
        case 'do': {
          this.next();
          const body = this.parseStmt();
          if (!this.atIdent('while')) this.fail("expected 'while' after do-body");
          this.next();
          this.expectOp('(', "after 'while'");
          const cond = this.parseExpr();
          this.expectOp(')', 'to close the do-while condition');
          return { kind: 'do', body, cond };
        }
        case 'for': {
          this.next();
          this.expectOp('(', "after 'for'");
          if (this.peek().kind === 'ident' && !AWK_KEYWORDS.has(this.peek().text)) {
            // try: for (var in array)
            const save = this.i;
            const name = this.next().text;
            if (this.atIdent('in')) {
              this.next();
              const arrTok = this.peek();
              if (arrTok.kind !== 'ident' || AWK_KEYWORDS.has(arrTok.text)) this.fail('expected array name after in');
              this.next();
              this.expectOp(')', 'to close the for-in header');
              return { kind: 'forin', name, array: arrTok.text, body: this.parseStmt() };
            }
            this.i = save; // plain for(;;) — rewind
          }
          const init = this.atOp(';') ? null : this.parseSimpleStmt();
          this.expectOp(';', 'after the for initializer');
          const cond = this.atOp(';') ? null : this.parseExpr();
          this.expectOp(';', 'after the for condition');
          const step = this.atOp(')') ? null : this.parseSimpleStmt();
          this.expectOp(')', 'to close the for header');
          return { kind: 'for', init, cond, step, body: this.parseStmt() };
        }
        case 'print': {
          this.next();
          const args: AwkExpr[] = [];
          if (this.startsOperand(true)) {
            args.push(this.parsePrintArg());
            while (this.eatOp(',')) {
              if (!this.startsOperand(true)) this.fail('expected an expression after , in print list');
              args.push(this.parsePrintArg());
            }
          }
          if (this.atOp('>')) this.fail('print redirection to files is not supported — redirect the whole awk command instead (awk ... > file)');
          if (this.atOp('|')) this.fail('print pipes are disabled in the sandbox');
          return { kind: 'print', args };
        }
        case 'printf': {
          this.next();
          const args: AwkExpr[] = [];
          if (this.startsOperand(true)) {
            args.push(this.parsePrintArg());
            while (this.eatOp(',')) {
              if (!this.startsOperand(true)) this.fail('expected an expression after , in printf list');
              args.push(this.parsePrintArg());
            }
          }
          if (this.atOp('>')) this.fail('printf redirection to files is not supported — redirect the whole awk command instead');
          return { kind: 'printf', args };
        }
        case 'next':
          this.next();
          return { kind: 'next' };
        case 'exit': {
          this.next();
          const code = this.startsOperand(true) ? this.parseExpr() : null;
          return { kind: 'exit', code };
        }
        case 'break':
          this.next();
          return { kind: 'break' };
        case 'continue':
          this.next();
          return { kind: 'continue' };
        case 'delete': {
          this.next();
          const arrTok = this.peek();
          if (arrTok.kind !== 'ident' || AWK_KEYWORDS.has(arrTok.text)) this.fail('expected array name after delete');
          this.next();
          this.expectOp('[', 'to open the delete subscript');
          const index = this.parseExpr();
          this.expectOp(']', 'to close the delete subscript');
          return { kind: 'delete', array: arrTok.text, index };
        }
        case 'getline':
        case 'system':
        case 'close':
          this.fail(`${t.text} is not available in the sandbox awk (no process or pipe I/O)`);
          break;
        case 'function':
          this.fail('user-defined functions are not supported by this awk subset');
          break;
        case 'return':
          this.fail('return is only valid inside user-defined functions (unsupported)');
          break;
        default:
          break;
      }
    }
    return this.parseSimpleStmt();
  }

  /** print/printf arguments: comparison allowed except a bare `>`. */
  private parsePrintArg(): AwkExpr {
    this.noRedirect = true;
    try {
      return this.parseExpr();
    } finally {
      this.noRedirect = false;
    }
  }

  private noRedirect = false;

  private parseSimpleStmt(): AwkStmt {
    if (this.atOp('{')) return { kind: 'block', body: this.parseBlock() };
    return { kind: 'expr', expr: this.parseExpr() };
  }

  // --- expressions (precedence ladder) -------------------------------------

  parseExpr(): AwkExpr {
    const lhs = this.parseTernary();
    const t = this.peek();
    if (t.kind === 'op') {
      const assignOps = ['=', '+=', '-=', '*=', '/=', '%=', '^='];
      if (assignOps.includes(t.text)) {
        const target = this.asLValue(lhs);
        if (target === null) this.fail(`left side of '${t.text}' is not assignable`);
        this.next();
        return { kind: 'assign', target, op: t.text, value: this.parseExpr() };
      }
    }
    return lhs;
  }

  private asLValue(expr: AwkExpr): AwkLValue | null {
    if (expr.kind === 'var' || expr.kind === 'field' || expr.kind === 'arrayGet') return expr;
    return null;
  }

  private parseTernary(): AwkExpr {
    const cond = this.parseOr();
    if (this.eatOp('?')) {
      const thenExpr = this.parseTernary();
      this.expectOp(':', 'in the ternary conditional');
      const elseExpr = this.parseTernary();
      return { kind: 'ternary', cond, thenExpr, elseExpr };
    }
    return cond;
  }

  private parseOr(): AwkExpr {
    let left = this.parseAnd();
    while (this.atOp('||')) {
      this.next();
      left = { kind: 'binary', op: '||', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): AwkExpr {
    let left = this.parseMatch();
    while (this.atOp('&&')) {
      this.next();
      left = { kind: 'binary', op: '&&', left, right: this.parseMatch() };
    }
    return left;
  }

  private parseMatch(): AwkExpr {
    let left = this.parseRelational();
    while (this.atOp('~') || this.atOp('!~')) {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): AwkExpr {
    let left = this.parseConcat();
    for (;;) {
      const t = this.peek();
      if (t.kind === 'ident' && t.text === 'in') {
        this.next();
        const arr = this.peek();
        if (arr.kind !== 'ident' || AWK_KEYWORDS.has(arr.text)) this.fail('expected array name after in');
        this.next();
        left = { kind: 'in', needle: left, array: arr.text };
        continue;
      }
      if (t.kind !== 'op') break;
      const cmps = ['==', '!=', '<', '<=', '>', '>='];
      if (!cmps.includes(t.text)) break;
      if (t.text === '>' && this.noRedirect) break;
      this.next();
      left = { kind: 'binary', op: t.text, left, right: this.parseConcat() };
    }
    return left;
  }

  private parseConcat(): AwkExpr {
    let left = this.parseAdditive();
    while (this.startsOperand()) {
      left = { kind: 'binary', op: 'concat', left, right: this.parseAdditive() };
    }
    return left;
  }

  private startsOperand(allowUnary = false): boolean {
    const t = this.peek();
    if (t.kind === 'eof') return false;
    if (t.kind === 'num' || t.kind === 'str' || t.kind === 'regex') return true;
    if (t.kind === 'op') {
      if (t.text === '$' || t.text === '(') return true;
      return allowUnary && (t.text === '-' || t.text === '+' || t.text === '!');
    }
    return !AWK_KEYWORDS.has(t.text);
  }

  private parseAdditive(): AwkExpr {
    let left = this.parseMultiplicative();
    while (this.atOp('+') || this.atOp('-')) {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): AwkExpr {
    let left = this.parseUnary();
    while (this.atOp('*') || this.atOp('/') || this.atOp('%')) {
      const op = this.next().text;
      left = { kind: 'binary', op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): AwkExpr {
    if (this.atOp('-')) {
      this.next();
      return { kind: 'unary', op: '-', operand: this.parseUnary() };
    }
    if (this.atOp('+')) {
      this.next();
      return { kind: 'unary', op: '+', operand: this.parseUnary() };
    }
    if (this.atOp('!')) {
      this.next();
      return { kind: 'unary', op: '!', operand: this.parseUnary() };
    }
    if (this.atOp('++') || this.atOp('--')) {
      const op = this.next().text as '++' | '--';
      const operand = this.parseUnary();
      const target = this.asLValue(operand);
      if (target === null) this.fail(`operand of prefix '${op}' is not assignable`);
      return { kind: 'incdec', op, target, prefix: true };
    }
    return this.parsePower();
  }

  private parsePower(): AwkExpr {
    const base = this.parsePostfix();
    if (this.atOp('^')) {
      this.next();
      return { kind: 'binary', op: '^', left: base, right: this.parseUnary() };
    }
    return base;
  }

  private parsePostfix(): AwkExpr {
    const expr = this.parsePrimary();
    if ((this.atOp('++') || this.atOp('--')) && expr !== null) {
      const target = this.asLValue(expr);
      if (target !== null) {
        const op = this.next().text as '++' | '--';
        return { kind: 'incdec', op, target, prefix: false };
      }
    }
    return expr;
  }

  private parsePrimary(): AwkExpr {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      return { kind: 'num', value: typeof t.value === 'number' ? t.value : Number.parseFloat(t.text) };
    }
    if (t.kind === 'str') {
      this.next();
      return { kind: 'str', value: typeof t.value === 'string' ? t.value : t.text };
    }
    if (t.kind === 'regex') {
      this.next();
      return { kind: 'regex', regex: this.compileRegex(t.text, t.pos) };
    }
    if (t.kind === 'op') {
      if (t.text === '$') {
        this.next();
        return { kind: 'field', index: this.parsePostfix() };
      }
      if (t.text === '(') {
        this.next();
        const savedNoRedirect = this.noRedirect;
        this.noRedirect = false;
        let inner: AwkExpr;
        try {
          inner = this.parseExpr();
        } finally {
          this.noRedirect = savedNoRedirect;
        }
        this.expectOp(')', 'to close the parenthesized expression');
        return inner;
      }
      if (t.text === '{') this.fail('unexpected action block inside an expression');
    }
    if (t.kind === 'ident') {
      if (AWK_KEYWORDS.has(t.text)) this.fail(`unexpected keyword '${t.text}' in expression`);
      this.next();
      if (this.atOp('(')) {
        this.next();
        const args: AwkExpr[] = [];
        const savedNoRedirect = this.noRedirect;
        this.noRedirect = false;
        try {
          if (!this.atOp(')')) {
            args.push(this.parseExpr());
            while (this.eatOp(',')) args.push(this.parseExpr());
          }
        } finally {
          this.noRedirect = savedNoRedirect;
        }
        this.expectOp(')', `to close the call to ${t.text}()`);
        if (BLOCKED_BUILTINS.has(t.text)) {
          throw new AwkProgramError(`${t.text}() is not available in the sandbox awk (no process or pipe I/O)`);
        }
        if (!BUILTIN_FUNCS.has(t.text)) this.fail(`call to undefined function '${t.text}'`);
        return { kind: 'call', name: t.text, args };
      }
      if (this.atOp('[')) {
        this.next();
        const index = this.parseExpr();
        this.expectOp(']', 'to close the array subscript');
        return { kind: 'arrayGet', array: t.text, index };
      }
      return { kind: 'var', name: t.text };
    }
    this.fail('expected an expression');
  }
}

// ---------------------------------------------------------------------------
// printf formatting (shared with the sprintf() built-in)
// ---------------------------------------------------------------------------

function formatPrintf(fmt: string, args: readonly AwkVal[]): string {
  let out = '';
  let ai = 0;
  for (let i = 0; i < fmt.length; i += 1) {
    const ch = fmt[i];
    if (ch !== '%') {
      out += ch;
      continue;
    }
    if (fmt[i + 1] === '%') {
      out += '%';
      i += 1;
      continue;
    }
    let j = i + 1;
    let flags = '';
    while ('-+ 0#'.includes(fmt[j] ?? '')) {
      flags += fmt[j];
      j += 1;
    }
    let width = 0;
    while (/[0-9]/.test(fmt[j] ?? '')) {
      width = width * 10 + Number.parseInt(fmt[j], 10);
      j += 1;
    }
    let precision = -1;
    if (fmt[j] === '.') {
      j += 1;
      precision = 0;
      while (/[0-9]/.test(fmt[j] ?? '')) {
        precision = precision * 10 + Number.parseInt(fmt[j], 10);
        j += 1;
      }
    }
    const conv = fmt[j];
    if (conv === undefined) throw new AwkProgramError('printf: incomplete format specifier');
    i = j;

    const arg: AwkVal = ai < args.length ? args[ai] : '';
    ai += 1;
    let rendered: string;
    switch (conv) {
      case 'd':
      case 'i': {
        const n = Math.trunc(toNum(arg));
        rendered = String(Math.abs(n));
        if (precision >= 0) rendered = rendered.padStart(precision, '0');
        if (n < 0) rendered = `-${rendered}`;
        else if (flags.includes('+')) rendered = `+${rendered}`;
        else if (flags.includes(' ')) rendered = ` ${rendered}`;
        break;
      }
      case 'u': {
        const n = Math.trunc(toNum(arg)) >>> 0;
        rendered = String(n);
        break;
      }
      case 'c': {
        if (typeof arg === 'number') rendered = String.fromCharCode(Math.trunc(arg) & 0xff);
        else rendered = arg.length > 0 ? arg[0] : '';
        break;
      }
      case 's': {
        rendered = toStr(arg);
        if (precision >= 0) rendered = rendered.slice(0, precision);
        break;
      }
      case 'f':
      case 'F': {
        const p = precision >= 0 ? precision : 6;
        rendered = toNum(arg).toFixed(p);
        break;
      }
      case 'e':
      case 'E': {
        const p = precision >= 0 ? precision : 6;
        rendered = toNum(arg).toExponential(p);
        if (conv === 'E') rendered = rendered.toUpperCase();
        break;
      }
      case 'g':
      case 'G': {
        const p = precision >= 0 && precision > 0 ? precision : 6;
        rendered = formatG(toNum(arg), p);
        if (conv === 'G') rendered = rendered.toUpperCase();
        break;
      }
      case 'x':
      case 'X': {
        const n = Math.trunc(toNum(arg)) >>> 0;
        rendered = conv === 'x' ? n.toString(16) : n.toString(16).toUpperCase();
        if (flags.includes('#')) rendered = `0${conv}${rendered}`;
        break;
      }
      case 'o': {
        const n = Math.trunc(toNum(arg)) >>> 0;
        rendered = n.toString(8);
        if (flags.includes('#')) rendered = `0${rendered}`;
        break;
      }
      default:
        throw new AwkProgramError(`printf: unsupported format specifier '%${conv}' (supported: c d i e E f g G o s u x X %%)`);
    }
    if (width > rendered.length) {
      rendered = flags.includes('-')
        ? rendered.padEnd(width, ' ')
        : flags.includes('0') && 'difeEgGuoxX'.includes(conv)
          ? rendered.padStart(width, '0')
          : rendered.padStart(width, ' ');
    }
    out += rendered;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Interpreter
// ---------------------------------------------------------------------------

interface AwkInput {
  readonly label: string;
  readonly lines: readonly string[];
}

const MAX_RECORDS = 50_000;
const OP_BUDGET_MS = 5_000;

class AwkInterpreter {
  private readonly out: (line: string) => void;
  private readonly deadline: number;
  private readonly vars = new Map<string, AwkVal>();
  private readonly arrays = new Map<string, Map<string, AwkVal>>();
  private record = '';
  private fields: string[] = [];
  private pendingOut = '';
  private exitCode = 0;

  constructor(out: (line: string) => void) {
    this.out = out;
    this.deadline = Date.now() + OP_BUDGET_MS;
    this.vars.set('FS', ' ');
    this.vars.set('OFS', ' ');
    this.vars.set('ORS', '\n');
    this.vars.set('RS', '\n');
    this.vars.set('NR', 0);
    this.vars.set('NF', 0);
    this.vars.set('FNR', 0);
    this.vars.set('FILENAME', '');
    this.vars.set('RSTART', 0);
    this.vars.set('RLENGTH', -1);
    this.vars.set('SUBSEP', '\x1c');
  }

  /** Pre-seeds a -v var=value assignment (strings; strnum-aware compares). */
  setVar(name: string, value: AwkVal): void {
    this.vars.set(name, value);
  }

  private tick(): void {
    if (Date.now() > this.deadline) {
      throw new AwkProgramError('operation budget exceeded (5s) — the awk program performs too much work for the sandbox');
    }
  }

  private emit(text: string): void {
    this.pendingOut += text;
    const lines = this.pendingOut.split('\n');
    this.pendingOut = lines.pop() ?? '';
    for (const line of lines) this.out(line);
  }

  private flush(): void {
    if (this.pendingOut !== '') {
      this.out(this.pendingOut);
      this.pendingOut = '';
    }
  }

  // --- record & field management -------------------------------------------

  private fieldSplit(text: string): string[] {
    const fs = toStr(this.vars.get('FS') ?? ' ');
    if (fs === ' ') {
      return text.replace(/^[ \t\n]+/, '').replace(/[ \t\n]+$/, '').split(/[ \t\n]+/).filter((p) => p !== '');
    }
    if (fs.length === 1) return text.split(fs);
    try {
      return text.split(new RegExp(fs));
    } catch {
      throw new AwkProgramError(`invalid FS regular expression '${fs}'`);
    }
  }

  private setRecord(text: string): void {
    this.record = text;
    this.fields = this.fieldSplit(text);
    this.vars.set('NF', this.fields.length);
  }

  private fieldGet(index: number): string {
    if (index === 0) return this.record;
    return index >= 1 && index <= this.fields.length ? this.fields[index - 1] : '';
  }

  private fieldSet(index: number, text: string): void {
    if (index === 0) {
      this.setRecord(text);
      return;
    }
    if (index < 1 || index > 65536) throw new AwkProgramError(`attempt to access field ${index}`);
    while (this.fields.length < index) this.fields.push('');
    this.fields[index - 1] = text;
    if (index > Number(this.vars.get('NF') ?? 0)) this.vars.set('NF', this.fields.length);
    this.rebuildRecord();
  }

  private rebuildRecord(): void {
    const ofs = toStr(this.vars.get('OFS') ?? ' ');
    this.record = this.fields.slice(0, Math.max(1, Number(this.vars.get('NF') ?? this.fields.length))).join(ofs);
  }

  private array(name: string): Map<string, AwkVal> {
    let map = this.arrays.get(name);
    if (map === undefined) {
      map = new Map();
      this.arrays.set(name, map);
    }
    return map;
  }

  // --- lvalue read/write -----------------------------------------------------

  private readLValue(target: AwkLValue): AwkVal {
    if (target.kind === 'var') return this.vars.get(target.name) ?? '';
    if (target.kind === 'field') return this.fieldGet(this.fieldIndex(target.index));
    return this.array(target.array).get(toStr(this.evalExpr(target.index))) ?? '';
  }

  private writeLValue(target: AwkLValue, value: AwkVal): void {
    if (target.kind === 'var') {
      if (target.name === 'NF') {
        const n = Math.trunc(toNum(value));
        if (n < 0) throw new AwkProgramError('assignment of negative value to NF');
        this.vars.set('NF', n);
        if (n <= this.fields.length) this.fields = this.fields.slice(0, n);
        else while (this.fields.length < n) this.fields.push('');
        this.rebuildRecord();
        return;
      }
      this.vars.set(target.name, value);
      return;
    }
    if (target.kind === 'field') {
      this.fieldSet(this.fieldIndex(target.index), toStr(value));
      return;
    }
    this.array(target.array).set(toStr(this.evalExpr(target.index)), value);
  }

  private fieldIndex(expr: AwkExpr): number {
    const n = Math.trunc(toNum(this.evalExpr(expr)));
    if (n < 0) throw new AwkProgramError(`attempt to access field ${n}`);
    return n;
  }

  // --- expression evaluation ---------------------------------------------------

  evalExpr(expr: AwkExpr): AwkVal {
    switch (expr.kind) {
      case 'num':
        return expr.value;
      case 'str':
        return expr.value;
      case 'regex':
        return expr.regex.test(this.record) ? 1 : 0;
      case 'field':
        return this.fieldGet(this.fieldIndex(expr.index));
      case 'var':
        return this.vars.get(expr.name) ?? '';
      case 'arrayGet':
        return this.array(expr.array).get(toStr(this.evalExpr(expr.index))) ?? '';
      case 'in':
        return this.array(expr.array).has(toStr(this.evalExpr(expr.needle))) ? 1 : 0;
      case 'assign': {
        if (expr.op === '=') {
          const value = this.evalExpr(expr.value);
          this.writeLValue(expr.target, value);
          return value;
        }
        const oldVal = this.readLValue(expr.target);
        const rhs = this.evalExpr(expr.value);
        const result = this.applyBinary(expr.op[0], oldVal, rhs);
        this.writeLValue(expr.target, result);
        return result;
      }
      case 'ternary':
        return truthy(this.evalExpr(expr.cond)) ? this.evalExpr(expr.thenExpr) : this.evalExpr(expr.elseExpr);
      case 'binary':
        return this.evalBinary(expr);
      case 'unary': {
        const v = this.evalExpr(expr.operand);
        if (expr.op === '-') return -toNum(v);
        if (expr.op === '+') return toNum(v);
        return truthy(v) ? 0 : 1;
      }
      case 'incdec': {
        const oldVal = toNum(this.readLValue(expr.target));
        const newVal = expr.op === '++' ? oldVal + 1 : oldVal - 1;
        this.writeLValue(expr.target, newVal);
        return expr.prefix ? newVal : oldVal;
      }
      case 'call':
        return this.evalCall(expr.name, expr.args);
      default: {
        const exhaustive: never = expr;
        throw new AwkProgramError(`unhandled expression node '${String(exhaustive)}'`);
      }
    }
  }

  private applyBinary(op: string, l: AwkVal, r: AwkVal): AwkVal {
    switch (op) {
      case '+':
        return toNum(l) + toNum(r);
      case '-':
        return toNum(l) - toNum(r);
      case '*':
        return toNum(l) * toNum(r);
      case '/': {
        const d = toNum(r);
        if (d === 0) throw new AwkProgramError('division by zero');
        return toNum(l) / d;
      }
      case '%': {
        const d = Math.trunc(toNum(r));
        if (d === 0) throw new AwkProgramError('division by zero in %');
        return Math.trunc(toNum(l)) % d;
      }
      case '^':
        return Math.pow(toNum(l), toNum(r));
      case 'concat':
        return toStr(l) + toStr(r);
      case '==':
        return compareVals(l, r) === 0 ? 1 : 0;
      case '!=':
        return compareVals(l, r) !== 0 ? 1 : 0;
      case '<':
        return compareVals(l, r) < 0 ? 1 : 0;
      case '<=':
        return compareVals(l, r) <= 0 ? 1 : 0;
      case '>':
        return compareVals(l, r) > 0 ? 1 : 0;
      case '>=':
        return compareVals(l, r) >= 0 ? 1 : 0;
      default:
        throw new AwkProgramError(`unhandled binary operator '${op}'`);
    }
  }

  private evalBinary(expr: { kind: 'binary'; op: string; left: AwkExpr; right: AwkExpr }): AwkVal {
    if (expr.op === '&&') {
      if (!truthy(this.evalExpr(expr.left))) return 0;
      return truthy(this.evalExpr(expr.right)) ? 1 : 0;
    }
    if (expr.op === '||') {
      if (truthy(this.evalExpr(expr.left))) return 1;
      return truthy(this.evalExpr(expr.right)) ? 1 : 0;
    }
    if (expr.op === '~' || expr.op === '!~') {
      const re =
        expr.right.kind === 'regex'
          ? expr.right.regex
          : this.coerceRegex(this.evalExpr(expr.right));
      const hit = re.test(toStr(this.evalExpr(expr.left)));
      return (expr.op === '~' ? hit : !hit) ? 1 : 0;
    }
    return this.applyBinary(expr.op, this.evalExpr(expr.left), this.evalExpr(expr.right));
  }

  private coerceRegex(v: AwkVal): RegExp {
    if (typeof v === 'string') {
      try {
        return new RegExp(v);
      } catch (thrown) {
        const detail = thrown instanceof Error ? thrown.message : String(thrown);
        throw new AwkProgramError(`invalid dynamic regex '${v}': ${detail}`);
      }
    }
    return new RegExp(toStr(v));
  }

  // --- built-in functions ------------------------------------------------------

  private evalCall(name: string, argExprs: readonly AwkExpr[]): AwkVal {
    const args = argExprs.map((a) => this.evalExpr(a));
    switch (name) {
      case 'length': {
        const v = args.length === 0 ? this.record : args[0];
        return Array.from(toStr(v)).length;
      }
      case 'substr': {
        if (args.length < 2) throw new AwkProgramError('substr requires (string, start [, length])');
        const s = toStr(args[0]);
        const m = Math.trunc(toNum(args[1]));
        const begin = Math.max(0, m - 1);
        if (args.length >= 3) {
          const n = Math.trunc(toNum(args[2]));
          if (m < 1) {
            const adjusted = n + (m - 1);
            return adjusted <= 0 ? '' : s.slice(0, Math.max(0, adjusted));
          }
          return n <= 0 ? '' : s.slice(begin, begin + n);
        }
        return s.slice(begin);
      }
      case 'index': {
        if (args.length < 2) throw new AwkProgramError('index requires (string, substring)');
        return toStr(args[0]).indexOf(toStr(args[1])) + 1;
      }
      case 'split': {
        if (args.length < 2) throw new AwkProgramError('split requires (string, array [, separator])');
        const parts = this.splitFor(toStr(args[0]), args.length >= 3 ? toStr(args[2]) : toStr(this.vars.get('FS') ?? ' '));
        const target = argExprs[1];
        if (target.kind !== 'var') throw new AwkProgramError('2nd argument of split must be an array name');
        const map = this.array(target.name);
        map.clear();
        parts.forEach((p, idx) => map.set(String(idx + 1), p));
        return parts.length;
      }
      case 'tolower':
        return args.length === 0 ? '' : toStr(args[0]).toLowerCase();
      case 'toupper':
        return args.length === 0 ? '' : toStr(args[0]).toUpperCase();
      case 'sub':
      case 'gsub': {
        if (args.length < 2) throw new AwkProgramError(`${name} requires (regex, replacement [, target])`);
        const re = argExprs[0].kind === 'regex' ? argExprs[0].regex : this.coerceRegex(args[0]);
        const rawRepl = toStr(args[1]);
        const targetExpr = args.length >= 3 ? argExprs[2] : null;
        const lvalue = targetExpr !== null ? this.asLValueExpr(targetExpr) : null;
        if (targetExpr !== null && lvalue === null) {
          throw new AwkProgramError(`3rd argument of ${name} must be a variable or field`);
        }
        const subject = toStr(targetExpr !== null && lvalue !== null ? this.readLValue(lvalue) : this.record);
        const useRegex =
          name === 'gsub' && !re.flags.includes('g') ? new RegExp(re.source, `${re.flags}g`) : re;
        const matches = subject.match(useRegex);
        const count = matches === null ? 0 : matches.length;
        const replaced = subject.replace(useRegex, (match: string, ...rest: unknown[]) => {
          const captures: string[] = [];
          for (const item of rest) {
            if (typeof item === 'string') captures.push(item);
            else if (item === undefined) captures.push('');
            else break; // offset (number) / named groups (object) end the capture list
          }
          return applySubReplacement(match, captures, rawRepl);
        });
        if (targetExpr !== null && lvalue !== null) {
          this.writeLValue(lvalue, replaced);
        } else {
          this.setRecord(replaced);
        }
        return count;
      }
      case 'match': {
        if (args.length < 2) throw new AwkProgramError('match requires (string, regex)');
        const re = argExprs[1].kind === 'regex' ? argExprs[1].regex : this.coerceRegex(args[1]);
        const m = re.exec(toStr(args[0]));
        if (m === null) {
          this.vars.set('RSTART', 0);
          this.vars.set('RLENGTH', -1);
          return 0;
        }
        this.vars.set('RSTART', m.index + 1);
        this.vars.set('RLENGTH', m[0].length);
        return m.index + 1;
      }
      case 'sprintf':
        if (args.length === 0) throw new AwkProgramError('sprintf requires a format string');
        return formatPrintf(toStr(args[0]), args.slice(1));
      default:
        throw new AwkProgramError(`call to unsupported built-in '${name}'`);
    }
  }

  private asLValueExpr(expr: AwkExpr): AwkLValue | null {
    if (expr.kind === 'var' || expr.kind === 'field' || expr.kind === 'arrayGet') return expr;
    return null;
  }

  private splitFor(text: string, fs: string): string[] {
    if (fs === ' ') {
      return text.replace(/^[ \t\n]+/, '').replace(/[ \t\n]+$/, '').split(/[ \t\n]+/).filter((p) => p !== '');
    }
    if (fs.length === 1) return text.split(fs);
    try {
      return text.split(new RegExp(fs));
    } catch {
      throw new AwkProgramError(`invalid field separator regex '${fs}'`);
    }
  }

  // --- statements ---------------------------------------------------------------

  private execStmt(stmt: AwkStmt): void {
    switch (stmt.kind) {
      case 'print': {
        const text =
          stmt.args.length === 0
            ? this.record
            : stmt.args.map((a) => toStr(this.evalExpr(a))).join(toStr(this.vars.get('OFS') ?? ' '));
        this.emit(`${text}${toStr(this.vars.get('ORS') ?? '\n')}`);
        return;
      }
      case 'printf': {
        if (stmt.args.length === 0) throw new AwkProgramError('printf requires a format string');
        const rendered = formatPrintf(
          toStr(this.evalExpr(stmt.args[0])),
          stmt.args.slice(1).map((a) => this.evalExpr(a)),
        );
        this.emit(rendered);
        return;
      }
      case 'expr':
        this.evalExpr(stmt.expr);
        return;
      case 'if':
        if (truthy(this.evalExpr(stmt.cond))) this.execStmt(stmt.thenStmt);
        else if (stmt.elseStmt !== null) this.execStmt(stmt.elseStmt);
        return;
      case 'while': {
        while (truthy(this.evalExpr(stmt.cond))) {
          this.tick();
          this.execLoopBody(stmt.body);
        }
        return;
      }
      case 'do': {
        for (;;) {
          this.tick();
          this.execLoopBody(stmt.body);
          if (!truthy(this.evalExpr(stmt.cond))) break;
        }
        return;
      }
      case 'for': {
        if (stmt.init !== null) this.execStmt(stmt.init);
        while (stmt.cond === null || truthy(this.evalExpr(stmt.cond))) {
          this.tick();
          this.execLoopBody(stmt.body);
          if (stmt.step !== null) this.execStmt(stmt.step);
        }
        return;
      }
      case 'forin': {
        const keys = [...this.array(stmt.array).keys()];
        for (const key of keys) {
          this.tick();
          this.vars.set(stmt.name, key);
          this.execLoopBody(stmt.body);
        }
        return;
      }
      case 'block':
        for (const inner of stmt.body) this.execStmt(inner);
        return;
      case 'next':
        throw new AwkControl('next', 0);
      case 'break':
        throw new AwkControl('break', 0);
      case 'continue':
        throw new AwkControl('continue', 0);
      case 'exit': {
        const code = stmt.code === null ? 0 : Math.trunc(toNum(this.evalExpr(stmt.code)));
        throw new AwkControl('exit', code);
      }
      case 'delete':
        this.array(stmt.array).delete(toStr(this.evalExpr(stmt.index)));
        return;
      default: {
        const exhaustive: never = stmt;
        throw new AwkProgramError(`unhandled statement node '${String(exhaustive)}'`);
      }
    }
  }

  private execLoopBody(body: AwkStmt): void {
    try {
      this.execStmt(body);
    } catch (signal) {
      if (signal instanceof AwkControl && (signal.kind === 'break' || signal.kind === 'continue')) return;
      throw signal;
    }
  }

  // --- program driver ---------------------------------------------------------------

  run(items: readonly AwkItem[], inputs: readonly AwkInput[]): number {
    const begins = items.filter((it) => it.kind === 'begin');
    const ends = items.filter((it) => it.kind === 'end');
    const mains = items.filter((it) => it.kind === 'main');
    let exited = false;

    const runBlocks = (blocks: readonly AwkItem[], what: string): void => {
      for (const item of blocks) {
        this.tick();
        try {
          if (item.body !== null) for (const stmt of item.body) this.execStmt(stmt);
        } catch (signal) {
          if (signal instanceof AwkControl) {
            if (signal.kind === 'exit') {
              this.exitCode = signal.code;
              exited = true;
              return;
            }
            throw new AwkProgramError(`${signal.kind} used outside its allowed context (${what})`);
          }
          throw signal;
        }
      }
    };

    runBlocks(begins, 'BEGIN');

    if (!exited) {
      for (const input of inputs) {
        if (exited) break;
        this.vars.set('FILENAME', input.label);
        this.vars.set('FNR', 0);
        for (const line of input.lines) {
          if (exited) break;
          this.tick();
          this.vars.set('NR', toNum(this.vars.get('NR') ?? 0) + 1);
          this.vars.set('FNR', toNum(this.vars.get('FNR') ?? 0) + 1);
          this.setRecord(line);
          try {
            for (const item of mains) {
              if (this.patternMatches(item.pattern)) {
                if (item.body === null) this.emit(`${this.record}${toStr(this.vars.get('ORS') ?? '\n')}`);
                else for (const stmt of item.body) this.execStmt(stmt);
              }
            }
          } catch (signal) {
            if (signal instanceof AwkControl && signal.kind === 'next') continue;
            if (signal instanceof AwkControl && signal.kind === 'exit') {
              this.exitCode = signal.code;
              exited = true;
              break;
            }
            throw signal;
          }
        }
      }
    }

    runBlocks(ends, 'END');
    this.flush();
    return this.exitCode;
  }

  private patternMatches(pattern: AwkPattern): boolean {
    if (pattern.kind === 'always') return true;
    if (pattern.kind === 'regex') return pattern.regex.test(this.record);
    return truthy(this.evalExpr(pattern.expr));
  }
}

/** Renders an awk sub/gsub replacement against one match (callback-based —
 * avoids V8 String.replace "$&" quirks with bracket-adjacent sequences). */
function applySubReplacement(match: string, captures: readonly string[], awkRepl: string): string {
  let out = '';
  for (let i = 0; i < awkRepl.length; i += 1) {
    const ch = awkRepl[i];
    if (ch === '\\' && i + 1 < awkRepl.length) {
      const next = awkRepl[i + 1];
      if (next === '&') {
        out += '&';
        i += 1;
        continue;
      }
      if (/[1-9]/.test(next)) {
        out += captures[Number.parseInt(next, 10) - 1] ?? '';
        i += 1;
        continue;
      }
      if (next === '\\') {
        out += '\\';
        i += 1;
        continue;
      }
      out += '\\';
      continue;
    }
    if (ch === '&') {
      out += match;
      continue;
    }
    out += ch;
  }
  return out;
}

// ---------------------------------------------------------------------------
// `man awk` language reference
// ---------------------------------------------------------------------------

export const AWK_LANGUAGE_DOC: readonly string[] = [
  'PATTERN { ACTION } items run per input record (a line by default).',
  'Patterns: /regex/, BEGIN, END, or any expression (truthy -> run action).',
  'A pattern without an action prints the record; BEGIN/END run once.',
  'Fields: $0 is the record, $1..$N the fields (NF = count). Assigning to a',
  'field rebuilds $0 with OFS; assigning $0 re-splits with FS.',
  'Variables: user vars plus NR, NF, FNR, FS, OFS, ORS, RS, FILENAME,',
  'RSTART, RLENGTH. Uninitialized values read as "" / 0.',
  'Operators: = += -= *= /= %= ^=, ++ --, ?: , || && ! ~ !~,',
  '== != < <= > >=, + - * / % ^, and juxtaposition (string concat).',
  'Comparisons are numeric when both sides look numeric, else lexical.',
  'Statements: if/else, while, do-while, for (;;), for (k in arr),',
  'print, printf, next, exit [code], break, continue, delete arr[k].',
  'printf conversions: %c %d %i %e %E %f %g %G %o %s %u %x %X %% with',
  '"-+ 0#" flags, width and .precision.',
  'Built-ins: length substr index split tolower toupper sub gsub match',
  'sprintf. Arrays are associative (string keys), split() fills them 1..n.',
  'Sandbox limits: system(), getline, pipes and print-redirection are',
  'disabled; input is capped at 50,000 records and 5s of interpretation.',
];

// ---------------------------------------------------------------------------
// Command spec
// ---------------------------------------------------------------------------

interface PrescanResult {
  readonly vars: ReadonlyArray<{ key: string; value: string }>;
  readonly fs: string | null;
  readonly rest: readonly string[];
}

/** Collects repeatable -v name=value and -F delim occurrences from raw argv. */
function prescanAwkArgs(args: readonly string[]): PrescanResult {
  const vars: { key: string; value: string }[] = [];
  let fs: string | null = null;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      rest.push(...args.slice(i));
      break;
    }
    if (arg === '-v' && i + 1 < args.length) {
      vars.push(splitAssignment(args[i + 1]));
      i += 1;
      continue;
    }
    if (arg.startsWith('-v') && arg.length > 2 && !arg.startsWith('--')) {
      vars.push(splitAssignment(arg.slice(2)));
      continue;
    }
    if (arg === '-F' && i + 1 < args.length) {
      fs = args[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith('-F') && arg.length > 2 && !arg.startsWith('--')) {
      fs = arg.slice(2);
      continue;
    }
    rest.push(arg);
  }
  return { vars, fs, rest };
}

function splitAssignment(raw: string): { key: string; value: string } {
  const eq = raw.indexOf('=');
  if (eq <= 0) return { key: raw, value: '' };
  return { key: raw.slice(0, eq), value: raw.slice(eq + 1) };
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const awkSpec: CommandSpec = {
  name: 'awk',
  summary:
    'awk-subset interpreter (-F sep, -v var=val; patterns, fields, arrays, printf, control flow)',
  usage: "awk [-F delim] [-v name=value] 'program' [file ...]   (pipes/system() disabled; 50k records, 5s budget)",
  async execute(ctx) {
    const prescan = prescanAwkArgs(ctx.args);
    const parsed = parseArgs(prescan.rest, { flags: [], options: [] });
    for (const e of parsed.errors) ctx.stderr(`awk: ${e}`);
    if (parsed.errors.length > 0) return 2;

    const program = parsed.positional[0];
    if (program === undefined) {
      ctx.stderr("awk: missing program (usage: awk [-F delim] 'program' [file ...])");
      return 2;
    }
    const files = parsed.positional.slice(1);

    // Parse & compile the program up front — syntax errors abort before any I/O.
    let items: AwkItem[];
    const lexed = tokenizeAwk(program);
    if ('error' in lexed) {
      ctx.stderr(`awk: ${lexed.error}`);
      return 2;
    }
    try {
      items = new AwkParser(lexed.tokens).parseProgram();
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      ctx.stderr(`awk: ${message}`);
      return 2;
    }

    // Gather inputs: listed files (or stdin), split into records by RS.
    const rsAssignment = prescan.vars.find((v) => v.key === 'RS');
    const rsValue = rsAssignment !== undefined ? rsAssignment.value : null;
    if (rsValue !== null && rsValue.length > 1) {
      ctx.stderr('awk: multi-character RS is not supported in the sandbox (single character or newline only)');
      return 2;
    }

    const inputs: AwkInput[] = [];
    const needsRecords = items.some((it) => it.kind === 'main');
    if (files.length === 0) {
      if (ctx.stdin === null) {
        if (needsRecords) {
          ctx.stderr('awk: no input (pass files or pipe text in)');
          return 2;
        }
        // BEGIN/END-only programs run without any input (POSIX awk).
      } else {
        inputs.push({ label: '-', lines: splitByRs(ctx.stdin, rsValue) });
      }
    } else {
      let failed = false;
      for (const given of files) {
        const abs = resolvePath(ctx.cwd.value, given);
        const res = await ctx.vfs.readNodeBytes(abs);
        if (!res.ok) {
          ctx.stderr(`awk: ${given}: No such file or directory`);
          failed = true;
          continue;
        }
        if (looksBinary(res.value.bytes)) {
          ctx.stderr(`awk: ${given}: binary file (refusing to process)`);
          failed = true;
          continue;
        }
        inputs.push({ label: given, lines: splitByRs(decodeUtf8(res.value.bytes), rsValue) });
      }
      if (failed) return 2;
    }

    const total = inputs.reduce((sum, input) => sum + input.lines.length, 0);
    if (total > MAX_RECORDS) {
      ctx.stderr(`awk: input exceeds the ${MAX_RECORDS.toLocaleString('en-US')}-record sandbox cap (${total} records)`);
      return 2;
    }

    const interp = new AwkInterpreter(ctx.stdout);
    for (const assignment of prescan.vars) {
      if (!NAME_RE.test(assignment.key)) {
        ctx.stderr(`awk: invalid -v variable name '${assignment.key}'`);
        return 2;
      }
      interp.setVar(assignment.key, assignment.value);
    }
    if (prescan.fs !== null) interp.setVar('FS', prescan.fs);

    try {
      return interp.run(items, inputs);
    } catch (thrown) {
      if (thrown instanceof AwkProgramError) {
        ctx.stderr(`awk: ${thrown.message}`);
        return 2;
      }
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      ctx.stderr(`awk: internal error: ${message}`);
      return 2;
    }
  },
};

/** Splits text into records honoring a single-character RS (default newline). */
function splitByRs(text: string, rs: string | null): string[] {
  if (rs === null || rs === '\n') return splitLines(text);
  if (text.length === 0) return [];
  const normalized = text.endsWith(rs) ? text.slice(0, -rs.length) : text;
  return normalized.split(rs);
}
