// ============================================================================
// TERMINAL COMMAND ENGINE — jq (little-language JSON processor)
// ----------------------------------------------------------------------------
// A real jq-subset engine: hand-written lexer (punctuation, numbers, $vars,
// .field tokens, strings with \(...) interpolation parts), recursive-descent
// parser (pipe -> comma -> alternative // -> or -> and -> comparison ->
// additive -> multiplicative -> unary -> postfix -> primary), and a
// generator-based runtime evaluating each filter to a LIST of results.
// Supported filters: ., .foo, .foo.bar, .foo[], .[], .[N], .[start:end],
// .["k"], pipe |, comma, object construction {a: .b, "k": v, name, $var},
// array construction [...], arithmetic (+ - * / %), comparisons, and/or/not,
// if/then/elif/else/end, alternative //, string interpolation "\(.x)", $vars,
// and built-ins: length keys keys_unsorted values type select map not empty
// add min max sort unique reverse tostring tonumber join has floor first
// last tojson fromjson ascii_downcase ascii_upcase. Flags: -r raw output,
// -c compact, -n null input, -s slurp, --arg k v, --argjson k v. Inputs come
// from stdin or VFS files and are parsed by a local bounds/position-aware
// JSON parser (no eval). Parse errors exit 3, runtime errors exit 5 with
// the offending filter position.
// ============================================================================

import { resolvePath } from '../paths';
import { decodeUtf8 } from '../text';
import type { CommandSpec } from '../types';

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

type JqObject = { [key: string]: JqValue };
type JqValue = null | boolean | number | string | JqValue[] | JqObject;

function jqTypeOf(v: JqValue): 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object' {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'string') return 'string';
  if (Array.isArray(v)) return 'array';
  return 'object';
}

/** jq truthiness: only false and null are falsy. */
function jqTruthy(v: JqValue): boolean {
  return v !== null && v !== false;
}

/** Compact JSON rendering (tostring / interpolation semantics). */
function jqToString(v: JqValue): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function jqDeepEqual(a: JqValue, b: JqValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** jq total order: null < false < true < numbers < strings < arrays < objects. */
function jqCompare(a: JqValue, b: JqValue): number {
  const rank = (v: JqValue): number => {
    switch (jqTypeOf(v)) {
      case 'null':
        return 0;
      case 'boolean':
        return v === true ? 2 : 1;
      case 'number':
        return 3;
      case 'string':
        return 4;
      case 'array':
        return 5;
      default:
        return 6;
    }
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  switch (jqTypeOf(a)) {
    case 'null':
      return 0;
    case 'boolean':
      return a === b ? 0 : a === false ? -1 : 1;
    case 'number':
      return (a as number) - (b as number) < 0 ? -1 : (a as number) === (b as number) ? 0 : 1;
    case 'string': {
      const sa = a as string;
      const sb = b as string;
      return sa < sb ? -1 : sa === sb ? 0 : 1;
    }
    case 'array': {
      const aa = a as JqValue[];
      const bb = b as JqValue[];
      const n = Math.min(aa.length, bb.length);
      for (let i = 0; i < n; i += 1) {
        const c = jqCompare(aa[i], bb[i]);
        if (c !== 0) return c;
      }
      return aa.length - bb.length;
    }
    default: {
      const ka = Object.keys(a as JqObject).sort();
      const kb = Object.keys(b as JqObject).sort();
      const c = jqCompare(ka, kb);
      if (c !== 0) return c;
      for (const key of ka) {
        const kv = jqCompare((a as JqObject)[key], (b as JqObject)[key]);
        if (kv !== 0) return kv;
      }
      return 0;
    }
  }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

class JqCompileError extends Error {
  constructor(
    message: string,
    readonly pos: number,
  ) {
    super(message);
  }
}

class JqRuntimeError extends Error {
  constructor(
    message: string,
    readonly pos: number,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Local safe JSON parser (stream-capable, position-aware, depth-capped)
// ---------------------------------------------------------------------------

const JSON_MAX_DEPTH = 128;

class JsonParser {
  private readonly text: string;
  private pos = 0;
  private depth = 0;

  constructor(text: string) {
    this.text = text;
  }

  private fail(message: string): never {
    throw new JqCompileError(`${message} (at character ${this.pos + 1})`, this.pos);
  }

  private skipWs(): void {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos += 1;
  }

  private peek(): string {
    return this.pos < this.text.length ? this.text[this.pos] : '';
  }

  private expect(ch: string): void {
    if (this.peek() !== ch) this.fail(`expected '${ch}'`);
    this.pos += 1;
  }

  parseDocumentStream(): JqValue[] {
    const values: JqValue[] = [];
    this.skipWs();
    while (this.pos < this.text.length) {
      values.push(this.parseValue());
      this.skipWs();
    }
    return values;
  }

  private parseValue(): JqValue {
    this.depth += 1;
    if (this.depth > JSON_MAX_DEPTH) this.fail('JSON nesting exceeds 128 levels');
    try {
      switch (this.peek()) {
        case '{':
          return this.parseObject();
        case '[':
          return this.parseArray();
        case '"':
          return this.parseString();
        case 't':
          return this.parseKeyword('true', true);
        case 'f':
          return this.parseKeyword('false', false);
        case 'n':
          return this.parseKeyword('null', null);
        default:
          return this.parseNumber();
      }
    } finally {
      this.depth -= 1;
    }
  }

  private parseKeyword(word: string, value: JqValue): JqValue {
    if (this.text.slice(this.pos, this.pos + word.length) !== word) this.fail(`invalid literal (expected '${word}')`);
    this.pos += word.length;
    return value;
  }

  private parseNumber(): JqValue {
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.text.slice(this.pos));
    if (m === null) this.fail('unexpected character in JSON document');
    this.pos += m[0].length;
    const n = Number.parseFloat(m[0]);
    if (!Number.isFinite(n)) this.fail('number out of range');
    return n;
  }

  private parseString(): string {
    this.expect('"');
    let out = '';
    for (;;) {
      if (this.pos >= this.text.length) this.fail('unterminated string');
      const ch = this.text[this.pos];
      if (ch === '"') {
        this.pos += 1;
        return out;
      }
      if (ch === '\\') {
        const esc = this.text[this.pos + 1];
        this.pos += 2;
        switch (esc) {
          case '"':
            out += '"';
            break;
          case '\\':
            out += '\\';
            break;
          case '/':
            out += '/';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'u': {
            const hex = this.text.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('invalid \\u escape');
            this.pos += 4;
            out += String.fromCharCode(Number.parseInt(hex, 16));
            break;
          }
          default:
            this.fail(`invalid escape '\\${esc ?? ''}'`);
        }
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) this.fail('control character in string');
      out += ch;
      this.pos += 1;
    }
  }

  private parseArray(): JqValue[] {
    this.expect('[');
    const items: JqValue[] = [];
    this.skipWs();
    if (this.peek() === ']') {
      this.pos += 1;
      return items;
    }
    for (;;) {
      this.skipWs();
      items.push(this.parseValue());
      this.skipWs();
      if (this.peek() === ',') {
        this.pos += 1;
        continue;
      }
      this.expect(']');
      return items;
    }
  }

  private parseObject(): JqObject {
    this.expect('{');
    const obj: JqObject = {};
    this.skipWs();
    if (this.peek() === '}') {
      this.pos += 1;
      return obj;
    }
    for (;;) {
      this.skipWs();
      if (this.peek() !== '"') this.fail('expected string key in object');
      const key = this.parseString();
      this.skipWs();
      this.expect(':');
      this.skipWs();
      obj[key] = this.parseValue();
      this.skipWs();
      if (this.peek() === ',') {
        this.pos += 1;
        continue;
      }
      this.expect('}');
      return obj;
    }
  }
}

// ---------------------------------------------------------------------------
// AST
// ---------------------------------------------------------------------------

type JqStrPart = { t: 'lit'; text: string } | { t: 'interp'; filter: JqFilter };

type JqObjectKey =
  | { kind: 'name'; name: string }
  | { kind: 'var'; name: string }
  | { kind: 'expr'; expr: JqFilter };

type CompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=';
type ArithOp = '+' | '-' | '*' | '/' | '%';

type JqFilter =
  | { kind: 'identity' }
  | { kind: 'access'; base: JqFilter; name: string; pos: number }
  | { kind: 'index'; base: JqFilter; index: JqFilter; pos: number }
  | { kind: 'slice'; base: JqFilter; start: JqFilter | null; end: JqFilter | null; pos: number }
  | { kind: 'iterate'; base: JqFilter; pos: number }
  | { kind: 'pipe'; left: JqFilter; right: JqFilter }
  | { kind: 'comma'; left: JqFilter; right: JqFilter }
  | { kind: 'alt'; left: JqFilter; right: JqFilter }
  | { kind: 'and' | 'or'; left: JqFilter; right: JqFilter }
  | { kind: 'compare'; op: CompareOp; left: JqFilter; right: JqFilter }
  | { kind: 'arith'; op: ArithOp; left: JqFilter; right: JqFilter; pos: number }
  | { kind: 'neg'; operand: JqFilter; pos: number }
  | { kind: 'optional'; inner: JqFilter }
  | { kind: 'literal'; value: JqValue }
  | { kind: 'string'; parts: readonly JqStrPart[]; pos: number }
  | { kind: 'var'; name: string; pos: number }
  | { kind: 'array'; inner: JqFilter | null }
  | { kind: 'object'; entries: readonly { key: JqObjectKey; value: JqFilter }[] }
  | { kind: 'if'; branches: readonly { cond: JqFilter; then: JqFilter }[]; elseBranch: JqFilter | null }
  | { kind: 'call'; name: string; args: readonly JqFilter[]; pos: number };

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

interface JqToken {
  readonly kind: 'num' | 'str' | 'ident' | 'field' | 'var' | 'punct' | 'eof';
  readonly text: string;
  readonly value?: number;
  readonly parts?: readonly ({ lit: string } | { src: string })[];
  readonly pos: number;
}

const JQ_PUNCT_TWO = ['//', '==', '!=', '<=', '>='];
const JQ_PUNCT_ONE = ['.', '[', ']', '{', '}', '(', ')', '|', ',', ':', ';', '?', '<', '>', '+', '-', '*', '/', '%'];

function lexJq(src: string): JqToken[] {
  const tokens: JqToken[] = [];
  let i = 0;

  const isIdentStart = (c: string): boolean => /[A-Za-z_]/.test(c);
  const isIdentChar = (c: string): boolean => /[A-Za-z0-9_]/.test(c);

  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }

    // .field token: '.' immediately followed by an identifier (no space).
    if (ch === '.' && isIdentStart(src[i + 1] ?? '')) {
      const start = i;
      i += 1;
      let name = '';
      while (i < src.length && isIdentChar(src[i])) {
        name += src[i];
        i += 1;
      }
      tokens.push({ kind: 'field', text: name, pos: start });
      continue;
    }

    if (ch === '"') {
      const scanned = lexJqString(src, i);
      tokens.push(scanned.token);
      i = scanned.nextPos;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const m = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (m === null) throw new JqCompileError('invalid number', i);
      tokens.push({ kind: 'num', text: m[0], value: Number.parseFloat(m[0]), pos: i });
      i += m[0].length;
      continue;
    }

    if (ch === '$' && isIdentStart(src[i + 1] ?? '')) {
      const start = i;
      i += 1;
      let name = '';
      while (i < src.length && isIdentChar(src[i])) {
        name += src[i];
        i += 1;
      }
      tokens.push({ kind: 'var', text: name, pos: start });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      let name = '';
      while (i < src.length && isIdentChar(src[i])) {
        name += src[i];
        i += 1;
      }
      tokens.push({ kind: 'ident', text: name, pos: start });
      continue;
    }

    const two = src.slice(i, i + 2);
    if (JQ_PUNCT_TWO.includes(two)) {
      tokens.push({ kind: 'punct', text: two, pos: i });
      i += 2;
      continue;
    }
    if (JQ_PUNCT_ONE.includes(ch)) {
      tokens.push({ kind: 'punct', text: ch, pos: i });
      i += 1;
      continue;
    }
    throw new JqCompileError(`unexpected character '${ch}'`, i);
  }
  tokens.push({ kind: 'eof', text: '', pos: src.length });
  return tokens;
}

/** Scans a jq string literal starting at src[start] === '"'. */
function lexJqString(src: string, start: number): { token: JqToken; nextPos: number } {
  const parts: ({ lit: string } | { src: string })[] = [];
  let lit = '';
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      if (lit !== '' || parts.length === 0) parts.push({ lit });
      return { token: { kind: 'str', text: src.slice(start, i + 1), parts, pos: start }, nextPos: i + 1 };
    }
    if (ch === '\\') {
      const esc = src[i + 1];
      if (esc === undefined) throw new JqCompileError('unterminated string', start);
      if (esc === '(') {
        // interpolation \( ... ) — find the balanced close, honoring nested
        // strings and escapes so the source slice is exact.
        if (lit !== '') {
          parts.push({ lit });
          lit = '';
        }
        let depth = 1;
        let j = i + 2;
        while (j < src.length && depth > 0) {
          const c = src[j];
          if (c === '"') {
            // skip a nested string literal
            j += 1;
            while (j < src.length && src[j] !== '"') {
              if (src[j] === '\\') j += 1;
              j += 1;
            }
            if (j >= src.length) throw new JqCompileError('unterminated string in interpolation', start);
            j += 1;
            continue;
          }
          if (c === '(') depth += 1;
          else if (c === ')') depth -= 1;
          j += 1;
        }
        if (depth !== 0) throw new JqCompileError('unterminated \\( interpolation', start);
        parts.push({ src: src.slice(i + 2, j - 1) });
        i = j;
        continue;
      }
      switch (esc) {
        case '"':
          lit += '"';
          break;
        case '\\':
          lit += '\\';
          break;
        case '/':
          lit += '/';
          break;
        case 'b':
          lit += '\b';
          break;
        case 'f':
          lit += '\f';
          break;
        case 'n':
          lit += '\n';
          break;
        case 'r':
          lit += '\r';
          break;
        case 't':
          lit += '\t';
          break;
        case 'u': {
          const hex = src.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new JqCompileError('invalid \\u escape', i);
          lit += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
          break;
        }
        default:
          throw new JqCompileError(`invalid escape '\\${esc}'`, i);
      }
      i += 2;
      continue;
    }
    lit += ch;
    i += 1;
  }
  throw new JqCompileError('unterminated string', start);
}

// ---------------------------------------------------------------------------
// Parser (pipe -> comma -> alternative -> or -> and -> comparison -> additive
// -> multiplicative -> unary -> postfix -> primary)
// ---------------------------------------------------------------------------

const JQ_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'end', 'and', 'or', 'as', 'def', 'reduce', 'foreach', 'try', 'catch', 'label', 'import', 'include']);

class JqParser {
  private readonly toks: readonly JqToken[];
  private i = 0;

  constructor(tokens: readonly JqToken[]) {
    this.toks = tokens;
  }

  private peek(): JqToken {
    return this.toks[this.i];
  }

  private next(): JqToken {
    return this.toks[this.i++];
  }

  private atPunct(text: string): boolean {
    const t = this.peek();
    return t.kind === 'punct' && t.text === text;
  }

  private atIdent(text: string): boolean {
    const t = this.peek();
    return t.kind === 'ident' && t.text === text;
  }

  private eatPunct(text: string): boolean {
    if (this.atPunct(text)) {
      this.i += 1;
      return true;
    }
    return false;
  }

  private expectPunct(text: string, what: string): void {
    if (!this.eatPunct(text)) this.fail(`expected '${text}' ${what}`);
  }

  private fail(message: string): never {
    const t = this.peek();
    const where = t.kind === 'eof' ? 'end of filter' : `'${t.text}' at character ${t.pos + 1}`;
    throw new JqCompileError(`${message} (near ${where})`, t.pos);
  }

  parseFilter(): JqFilter {
    const filter = this.parsePipe();
    if (this.peek().kind !== 'eof') this.fail('unexpected trailing input');
    return filter;
  }

  private parsePipe(): JqFilter {
    let left = this.parseComma();
    while (this.atPunct('|')) {
      this.next();
      left = { kind: 'pipe', left, right: this.parseComma() };
    }
    return left;
  }

  private parseComma(): JqFilter {
    let left = this.parseAlt();
    while (this.atPunct(',')) {
      this.next();
      left = { kind: 'comma', left, right: this.parseAlt() };
    }
    return left;
  }

  private parseAlt(): JqFilter {
    let left = this.parseOr();
    while (this.atPunct('//')) {
      this.next();
      left = { kind: 'alt', left, right: this.parseOr() };
    }
    return left;
  }

  private parseOr(): JqFilter {
    let left = this.parseAnd();
    while (this.atIdent('or')) {
      this.next();
      left = { kind: 'or', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): JqFilter {
    let left = this.parseCompare();
    while (this.atIdent('and')) {
      this.next();
      left = { kind: 'and', left, right: this.parseCompare() };
    }
    return left;
  }

  private parseCompare(): JqFilter {
    const left = this.parseAdditive();
    const t = this.peek();
    if (t.kind === 'punct' && ['==', '!=', '<', '<=', '>', '>='].includes(t.text)) {
      this.next();
      return { kind: 'compare', op: t.text as CompareOp, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): JqFilter {
    let left = this.parseMultiplicative();
    while (this.atPunct('+') || this.atPunct('-')) {
      const t = this.next();
      left = { kind: 'arith', op: t.text as '+' | '-', left, right: this.parseMultiplicative(), pos: t.pos };
    }
    return left;
  }

  private parseMultiplicative(): JqFilter {
    let left = this.parseUnary();
    while (this.atPunct('*') || this.atPunct('/') || this.atPunct('%')) {
      const t = this.next();
      left = { kind: 'arith', op: t.text as '*' | '/' | '%', left, right: this.parseUnary(), pos: t.pos };
    }
    return left;
  }

  private parseUnary(): JqFilter {
    if (this.atPunct('-')) {
      const t = this.next();
      return { kind: 'neg', operand: this.parseUnary(), pos: t.pos };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): JqFilter {
    let expr = this.parsePrimary();
    for (;;) {
      const t = this.peek();
      if (t.kind === 'field') {
        this.next();
        expr = { kind: 'access', base: expr, name: t.text, pos: t.pos };
        continue;
      }
      if (t.kind === 'punct' && t.text === '[') {
        this.next();
        if (this.eatPunct(']')) {
          expr = { kind: 'iterate', base: expr, pos: t.pos };
          continue;
        }
        if (this.atPunct(':')) {
          this.next();
          const end = this.parsePipeInBrackets();
          this.expectPunct(']', 'to close the slice');
          expr = { kind: 'slice', base: expr, start: null, end, pos: t.pos };
          continue;
        }
        const first = this.parsePipeInBrackets();
        if (this.eatPunct(':')) {
          const end = this.atPunct(']') ? null : this.parsePipeInBrackets();
          this.expectPunct(']', 'to close the slice');
          expr = { kind: 'slice', base: expr, start: first, end, pos: t.pos };
          continue;
        }
        this.expectPunct(']', 'to close the index');
        expr = { kind: 'index', base: expr, index: first, pos: t.pos };
        continue;
      }
      if (t.kind === 'punct' && t.text === '?') {
        this.next();
        expr = { kind: 'optional', inner: expr };
        continue;
      }
      return expr;
    }
  }

  /** Brackets bind a full pipe expression: .[a | b]. */
  private parsePipeInBrackets(): JqFilter {
    return this.parsePipe();
  }

  private parsePrimary(): JqFilter {
    const t = this.peek();
    switch (t.kind) {
      case 'num':
        this.next();
        return { kind: 'literal', value: t.value ?? 0 };
      case 'str': {
        this.next();
        const parts: JqStrPart[] = (t.parts ?? [{ lit: '' }]).map((p) =>
          'lit' in p ? ({ t: 'lit', text: p.lit } as JqStrPart) : ({ t: 'interp', filter: parseJqFilter(p.src) } as JqStrPart),
        );
        if (parts.every((p) => p.t === 'lit') && parts.length === 1) {
          return { kind: 'literal', value: (parts[0] as { t: 'lit'; text: string }).text };
        }
        return { kind: 'string', parts, pos: t.pos };
      }
      case 'field':
        this.next();
        return { kind: 'access', base: { kind: 'identity' }, name: t.text, pos: t.pos };
      case 'var':
        this.next();
        return { kind: 'var', name: t.text, pos: t.pos };
      case 'punct': {
        if (t.text === '.') {
          this.next();
          return { kind: 'identity' };
        }
        if (t.text === '(') {
          this.next();
          const inner = this.parsePipe();
          this.expectPunct(')', 'to close the parenthesized filter');
          return inner;
        }
        if (t.text === '[') {
          this.next();
          if (this.eatPunct(']')) return { kind: 'array', inner: null };
          const inner = this.parsePipe();
          this.expectPunct(']', 'to close the array construction');
          return { kind: 'array', inner };
        }
        if (t.text === '{') {
          return this.parseObject();
        }
        this.fail(`unexpected '${t.text}'`);
        break;
      }
      case 'ident': {
        if (t.text === 'if') return this.parseIf();
        if (t.text === 'true' || t.text === 'false' || t.text === 'null') {
          this.next();
          return { kind: 'literal', value: t.text === 'true' ? true : t.text === 'false' ? false : null };
        }
        if (JQ_KEYWORDS.has(t.text)) this.fail(`'${t.text}' is not supported by this jq subset`);
        this.next();
        if (this.atPunct('(')) {
          this.next();
          const args: JqFilter[] = [this.parsePipe()];
          while (this.eatPunct(';')) args.push(this.parsePipe());
          this.expectPunct(')', `to close the ${t.text}() arguments`);
          return { kind: 'call', name: t.text, args, pos: t.pos };
        }
        return { kind: 'call', name: t.text, args: [], pos: t.pos };
      }
      default:
        this.fail('expected a filter');
    }
  }

  private parseIf(): JqFilter {
    this.next(); // 'if'
    const branches: { cond: JqFilter; then: JqFilter }[] = [];
    const cond = this.parsePipe();
    if (!this.atIdent('then')) this.fail("expected 'then' after the if condition");
    this.next();
    const thenBranch = this.parsePipe();
    branches.push({ cond, then: thenBranch });
    let elseBranch: JqFilter | null = null;
    for (;;) {
      if (this.atIdent('elif')) {
        this.next();
        const c = this.parsePipe();
        if (!this.atIdent('then')) this.fail("expected 'then' after elif");
        this.next();
        const b = this.parsePipe();
        branches.push({ cond: c, then: b });
        continue;
      }
      if (this.atIdent('else')) {
        this.next();
        elseBranch = this.parsePipe();
      }
      if (!this.atIdent('end')) this.fail("expected 'end' to close the if expression");
      this.next();
      return { kind: 'if', branches, elseBranch };
    }
  }

  private parseObject(): JqFilter {
    this.expectPunct('{', 'to open the object construction');
    const entries: { key: JqObjectKey; value: JqFilter }[] = [];
    if (this.eatPunct('}')) return { kind: 'object', entries };
    for (;;) {
      const t = this.peek();
      if (t.kind === 'field') {
        this.next();
        entries.push({ key: { kind: 'name', name: t.text }, value: this.objectValueFor(t.text) });
      } else if (t.kind === 'var') {
        this.next();
        entries.push({
          key: { kind: 'name', name: t.text },
          value: { kind: 'var', name: t.text, pos: t.pos },
        });
      } else if (t.kind === 'ident') {
        this.next();
        entries.push({ key: { kind: 'name', name: t.text }, value: this.objectValueFor(t.text) });
      } else if (t.kind === 'str') {
        this.next();
        const parts = t.parts ?? [];
        const key = parts.length === 1 && 'lit' in parts[0] ? parts[0].lit : null;
        if (key === null) this.fail('object keys cannot use interpolation');
        entries.push({ key: { kind: 'name', name: key }, value: this.objectValueFor(key) });
      } else if (t.kind === 'punct' && t.text === '(') {
        this.next();
        const expr = this.parsePipe();
        this.expectPunct(')', 'to close the computed key');
        this.expectPunct(':', 'after the computed object key');
        entries.push({ key: { kind: 'expr', expr }, value: this.parseObjectValue() });
      } else {
        this.fail('expected an object key');
      }
      if (this.eatPunct(',')) continue;
      this.expectPunct('}', 'to close the object construction');
      return { kind: 'object', entries };
    }
  }

  /** {name} shorthand -> {name: .name}. */
  private objectValueFor(name: string): JqFilter {
    if (this.eatPunct(':')) return this.parseObjectValue();
    return { kind: 'access', base: { kind: 'identity' }, name, pos: -1 };
  }

  /** Object values parse at alternative level (pipes need parens). */
  private parseObjectValue(): JqFilter {
    return this.parseAlt();
  }
}

/** Parses a complete jq filter source (also used for \(...) interpolations). */
function parseJqFilter(src: string): JqFilter {
  return new JqParser(lexJq(src)).parseFilter();
}

// ---------------------------------------------------------------------------
// Runtime (generator semantics: every filter evaluates to a list of results)
// ---------------------------------------------------------------------------

interface JqEnv {
  readonly vars: ReadonlyMap<string, JqValue>;
}

function evalJq(f: JqFilter, input: JqValue, env: JqEnv): JqValue[] {
  switch (f.kind) {
    case 'identity':
      return [input];
    case 'access': {
      const out: JqValue[] = [];
      for (const base of evalJq(f.base, input, env)) out.push(accessValue(base, f.name, f.pos));
      return out;
    }
    case 'index': {
      const out: JqValue[] = [];
      for (const base of evalJq(f.base, input, env)) {
        for (const idx of evalJq(f.index, input, env)) out.push(indexValue(base, idx, f.pos));
      }
      return out;
    }
    case 'slice': {
      const out: JqValue[] = [];
      for (const base of evalJq(f.base, input, env)) {
        const starts = f.start === null ? [null] : evalJq(f.start, input, env);
        const ends = f.end === null ? [null] : evalJq(f.end, input, env);
        for (const s of starts) {
          for (const e of ends) out.push(sliceValue(base, s, e, f.pos));
        }
      }
      return out;
    }
    case 'iterate': {
      const out: JqValue[] = [];
      for (const base of evalJq(f.base, input, env)) {
        if (Array.isArray(base)) out.push(...base);
        else if (base !== null && typeof base === 'object') out.push(...Object.values(base));
        else throw new JqRuntimeError(`Cannot iterate over ${jqTypeOf(base)}`, f.pos);
      }
      return out;
    }
    case 'pipe': {
      const out: JqValue[] = [];
      for (const mid of evalJq(f.left, input, env)) out.push(...evalJq(f.right, mid, env));
      return out;
    }
    case 'comma':
      return [...evalJq(f.left, input, env), ...evalJq(f.right, input, env)];
    case 'alt': {
      let lefts: JqValue[];
      try {
        lefts = evalJq(f.left, input, env).filter(jqTruthy);
      } catch {
        lefts = []; // jq: errors on the left of // fall through to the right
      }
      if (lefts.length > 0) return lefts;
      return evalJq(f.right, input, env);
    }
    case 'and':
    case 'or': {
      const out: JqValue[] = [];
      const isAnd = f.kind === 'and';
      for (const l of evalJq(f.left, input, env)) {
        if (isAnd ? !jqTruthy(l) : jqTruthy(l)) {
          out.push(isAnd);
          continue;
        }
        for (const r of evalJq(f.right, input, env)) out.push(jqTruthy(r));
      }
      return out;
    }
    case 'compare': {
      const out: JqValue[] = [];
      for (const l of evalJq(f.left, input, env)) {
        for (const r of evalJq(f.right, input, env)) {
          switch (f.op) {
            case '==':
              out.push(jqDeepEqual(l, r));
              break;
            case '!=':
              out.push(!jqDeepEqual(l, r));
              break;
            case '<':
              out.push(jqCompare(l, r) < 0);
              break;
            case '<=':
              out.push(jqCompare(l, r) <= 0);
              break;
            case '>':
              out.push(jqCompare(l, r) > 0);
              break;
            default:
              out.push(jqCompare(l, r) >= 0);
              break;
          }
        }
      }
      return out;
    }
    case 'arith': {
      const out: JqValue[] = [];
      for (const l of evalJq(f.left, input, env)) {
        for (const r of evalJq(f.right, input, env)) out.push(jqArith(l, f.op, r, f.pos));
      }
      return out;
    }
    case 'neg': {
      const out: JqValue[] = [];
      for (const v of evalJq(f.operand, input, env)) {
        if (typeof v !== 'number') throw new JqRuntimeError(`${jqTypeOf(v)} cannot be negated`, f.pos);
        out.push(-v);
      }
      return out;
    }
    case 'optional': {
      try {
        return evalJq(f.inner, input, env);
      } catch (thrown) {
        if (thrown instanceof JqRuntimeError) return [];
        throw thrown;
      }
    }
    case 'literal':
      return [f.value];
    case 'string':
      return buildInterpolated(f.parts, 0, '', input, env);
    case 'var': {
      const value = env.vars.get(f.name);
      if (value === undefined) throw new JqRuntimeError(`$${f.name} is not defined (use --arg ${f.name} value)`, f.pos);
      return [value];
    }
    case 'array':
      return [f.inner === null ? [] : evalJq(f.inner, input, env)];
    case 'object':
      return buildObject(f.entries, 0, {}, input, env);
    case 'if': {
      const out: JqValue[] = [];
      const evalBranches = (idx: number): JqValue[] => {
        if (idx >= f.branches.length) {
          return f.elseBranch === null ? [input] : evalJq(f.elseBranch, input, env);
        }
        const branch = f.branches[idx];
        const results: JqValue[] = [];
        for (const c of evalJq(branch.cond, input, env)) {
          if (jqTruthy(c)) results.push(...evalJq(branch.then, input, env));
          else results.push(...evalBranches(idx + 1));
        }
        return results;
      };
      out.push(...evalBranches(0));
      return out;
    }
    case 'call':
      return evalCall(f, input, env);
    default: {
      const exhaustive: never = f;
      throw new JqRuntimeError(`unhandled filter node '${String(exhaustive)}'`, 0);
    }
  }
}

function accessValue(base: JqValue, name: string, pos: number): JqValue {
  if (base === null) return null;
  if (typeof base === 'object' && !Array.isArray(base)) return (base as JqObject)[name] ?? null;
  throw new JqRuntimeError(`Cannot index ${jqTypeOf(base)} with "${name}"`, pos);
}

function indexValue(base: JqValue, idx: JqValue, pos: number): JqValue {
  if (typeof idx === 'string') return accessValue(base, idx, pos);
  if (typeof idx === 'number') {
    if (base === null) return null;
    if (!Array.isArray(base)) throw new JqRuntimeError(`Cannot index ${jqTypeOf(base)} with number`, pos);
    const i = idx < 0 ? base.length + idx : idx;
    return i >= 0 && i < base.length ? base[i] : null;
  }
  throw new JqRuntimeError(`Cannot index ${jqTypeOf(base)} with ${jqTypeOf(idx)}`, pos);
}

function sliceValue(base: JqValue, start: JqValue, end: JqValue, pos: number): JqValue {
  if (base === null) return null;
  if (typeof base !== 'string' && !Array.isArray(base)) {
    throw new JqRuntimeError(`Cannot slice ${jqTypeOf(base)}`, pos);
  }
  const n = typeof base === 'string' ? base.length : (base as JqValue[]).length;
  const clamp = (v: JqValue): number | null => {
    if (v === null) return null;
    if (typeof v !== 'number') throw new JqRuntimeError('slice bounds must be numbers', pos);
    const raw = Math.trunc(v) < 0 ? n + Math.trunc(v) : Math.trunc(v);
    return Math.max(0, Math.min(n, raw));
  };
  const from = clamp(start) ?? 0;
  const to = clamp(end) ?? n;
  return typeof base === 'string' ? base.slice(from, Math.max(from, to)) : (base as JqValue[]).slice(from, Math.max(from, to));
}

function jqArith(l: JqValue, op: string, r: JqValue, pos: number): JqValue {
  switch (op) {
    case '+':
      if (l === null) return r;
      if (r === null) return l;
      if (typeof l === 'number' && typeof r === 'number') return l + r;
      if (typeof l === 'string' && typeof r === 'string') return l + r;
      if (Array.isArray(l) && Array.isArray(r)) return [...l, ...r];
      if (typeof l === 'object' && typeof r === 'object' && !Array.isArray(l) && !Array.isArray(r)) {
        return { ...(l as JqObject), ...(r as JqObject) };
      }
      throw new JqRuntimeError(`${jqTypeOf(l)} and ${jqTypeOf(r)} cannot be added`, pos);
    case '-':
      if (typeof l === 'number' && typeof r === 'number') return l - r;
      if (Array.isArray(l) && Array.isArray(r)) {
        return l.filter((item) => !r.some((other) => jqDeepEqual(item, other)));
      }
      throw new JqRuntimeError(`${jqTypeOf(l)} and ${jqTypeOf(r)} cannot be subtracted`, pos);
    case '*':
      if (typeof l === 'number' && typeof r === 'number') return l * r;
      if (typeof l === 'string' && typeof r === 'number') {
        const n = Math.trunc(r);
        if (n <= 0) return null;
        return l.repeat(n);
      }
      if (typeof l === 'object' && typeof r === 'object' && !Array.isArray(l) && !Array.isArray(r)) {
        return deepMerge(l as JqObject, r as JqObject);
      }
      throw new JqRuntimeError(`${jqTypeOf(l)} and ${jqTypeOf(r)} cannot be multiplied`, pos);
    case '/':
      if (typeof l === 'number' && typeof r === 'number') {
        if (r === 0) throw new JqRuntimeError(`${l} cannot be divided because the divisor is zero`, pos);
        return l / r;
      }
      if (typeof l === 'string' && typeof r === 'string') return l.split(r);
      throw new JqRuntimeError(`${jqTypeOf(l)} and ${jqTypeOf(r)} cannot be divided`, pos);
    default:
      if (typeof l === 'number' && typeof r === 'number') {
        const a = Math.trunc(l);
        const b = Math.trunc(r);
        if (b === 0) throw new JqRuntimeError('cannot compute the remainder because the divisor is zero', pos);
        return a % b;
      }
      throw new JqRuntimeError(`${jqTypeOf(l)} and ${jqTypeOf(r)} cannot be divided`, pos);
  }
}

function deepMerge(a: JqObject, b: JqObject): JqObject {
  const out: JqObject = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const prev = out[key];
    if (typeof prev === 'object' && prev !== null && !Array.isArray(prev) &&
        typeof value === 'object' && value !== null && !Array.isArray(value)) {
      out[key] = deepMerge(prev as JqObject, value as JqObject);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function buildInterpolated(parts: readonly JqStrPart[], idx: number, acc: string, input: JqValue, env: JqEnv): string[] {
  if (idx >= parts.length) return [acc];
  const part = parts[idx];
  if (part.t === 'lit') return buildInterpolated(parts, idx + 1, acc + part.text, input, env);
  const out: string[] = [];
  for (const v of evalJq(part.filter, input, env)) {
    out.push(...buildInterpolated(parts, idx + 1, acc + jqToString(v), input, env));
  }
  return out;
}

function buildObject(
  entries: readonly { key: JqObjectKey; value: JqFilter }[],
  idx: number,
  acc: JqObject,
  input: JqValue,
  env: JqEnv,
): JqValue[] {
  if (idx >= entries.length) return [{ ...acc }];
  const entry = entries[idx];
  const keyValues: string[] = [];
  if (entry.key.kind === 'name') keyValues.push(entry.key.name);
  else if (entry.key.kind === 'var') keyValues.push(entry.key.name);
  else {
    for (const k of evalJq(entry.key.expr, input, env)) {
      if (typeof k !== 'string') throw new JqRuntimeError('object keys must be strings', 0);
      keyValues.push(k);
    }
  }
  const out: JqValue[] = [];
  for (const key of keyValues) {
    for (const value of evalJq(entry.value, input, env)) {
      acc[key] = value;
      out.push(...buildObject(entries, idx + 1, acc, input, env));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Built-ins
// ---------------------------------------------------------------------------

function evalCall(f: { kind: 'call'; name: string; args: readonly JqFilter[]; pos: number }, input: JqValue, env: JqEnv): JqValue[] {
  const { name, args, pos } = f;
  const need = (n: number): void => {
    if (args.length !== n) throw new JqRuntimeError(`${name}/${n} expects ${n} argument(s)`, pos);
  };
  switch (name) {
    case 'empty':
      need(0);
      return [];
    case 'length':
      need(0);
      return [jqLength(input, pos)];
    case 'not':
      need(0);
      return [!jqTruthy(input)];
    case 'type':
      need(0);
      return [jqTypeOf(input)];
    case 'keys':
    case 'keys_unsorted': {
      need(0);
      if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
        const keys = Object.keys(input as JqObject);
        return [name === 'keys' ? keys.sort() : keys];
      }
      if (Array.isArray(input)) return [input.map((_, i) => i)];
      throw new JqRuntimeError(`${jqTypeOf(input)} has no keys`, pos);
    }
    case 'values':
      need(0);
      return input === null ? [] : [input]; // values == select(. != null)
    case 'select':
      need(1);
      return evalJq(args[0], input, env).some(jqTruthy) ? [input] : [];
    case 'map': {
      need(1);
      if (Array.isArray(input)) {
        return [input.flatMap((item) => evalJq(args[0], item, env))];
      }
      if (typeof input === 'object' && input !== null) {
        return [Object.values(input as JqObject).flatMap((item) => evalJq(args[0], item, env))];
      }
      throw new JqRuntimeError(`Cannot map over ${jqTypeOf(input)} (iterate arrays or objects)`, pos);
    }
    case 'add': {
      if (!Array.isArray(input) && (input === null || typeof input !== 'object')) {
        throw new JqRuntimeError(`Cannot add ${jqTypeOf(input)}`, pos);
      }
      const items = Array.isArray(input) ? input : Object.values(input as JqObject);
      if (items.length === 0) return [null];
      let acc = items[0];
      for (const item of items.slice(1)) acc = jqArith(acc, '+', item, pos);
      return [acc];
    }
    case 'min':
    case 'max': {
      if (!Array.isArray(input)) throw new JqRuntimeError(`${jqTypeOf(input)} is not an array`, pos);
      if (input.length === 0) return [null];
      let best = input[0];
      for (const item of input.slice(1)) {
        const c = jqCompare(item, best);
        if ((name === 'min' && c < 0) || (name === 'max' && c > 0)) best = item;
      }
      return [best];
    }
    case 'sort': {
      if (!Array.isArray(input)) throw new JqRuntimeError(`${jqTypeOf(input)} is not an array`, pos);
      return [[...input].sort((a, b) => jqCompare(a, b))];
    }
    case 'unique': {
      if (!Array.isArray(input)) throw new JqRuntimeError(`${jqTypeOf(input)} is not an array`, pos);
      const sorted = [...input].sort((a, b) => jqCompare(a, b));
      const out: JqValue[] = [];
      for (const item of sorted) {
        if (out.length === 0 || !jqDeepEqual(out[out.length - 1], item)) out.push(item);
      }
      return [out];
    }
    case 'reverse':
      if (typeof input === 'string') return [[...input].reverse().join('')];
      if (Array.isArray(input)) return [[...input].reverse()];
      throw new JqRuntimeError(`Cannot reverse ${jqTypeOf(input)}`, pos);
    case 'tostring':
      need(0);
      return [jqToString(input)];
    case 'tonumber': {
      need(0);
      if (typeof input === 'number') return [input];
      if (typeof input === 'string') {
        const trimmed = input.trim();
        const n = Number(trimmed);
        if (trimmed.length === 0 || !Number.isFinite(n)) {
          throw new JqRuntimeError(`Cannot parse '${input}' as number`, pos);
        }
        return [n];
      }
      throw new JqRuntimeError(`${jqTypeOf(input)} cannot be parsed as a number`, pos);
    }
    case 'tojson':
      need(0);
      return [JSON.stringify(input)];
    case 'fromjson': {
      need(0);
      if (typeof input !== 'string') throw new JqRuntimeError(`${jqTypeOf(input)} cannot be parsed as JSON`, pos);
      try {
        return [new JsonParser(input).parseDocumentStream()[0] ?? null];
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        throw new JqRuntimeError(`invalid JSON text: ${message}`, pos);
      }
    }
    case 'join': {
      need(1);
      if (!Array.isArray(input)) throw new JqRuntimeError(`${jqTypeOf(input)} is not an array`, pos);
      const seps = evalJq(args[0], input, env);
      if (seps.length !== 1 || typeof seps[0] !== 'string') {
        throw new JqRuntimeError('join separator must be a single string', pos);
      }
      const rendered = input.map((item) => {
        if (item === null) return '';
        if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') return jqToString(item);
        throw new JqRuntimeError(`Cannot join with ${jqTypeOf(item)} element`, pos);
      });
      return [rendered.join(seps[0] as string)];
    }
    case 'has': {
      need(1);
      const keys = evalJq(args[0], input, env);
      if (keys.length !== 1) throw new JqRuntimeError('has() expects a single key', pos);
      const key = keys[0];
      if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
        if (typeof key !== 'string') throw new JqRuntimeError('has() key must be a string for objects', pos);
        return [Object.prototype.hasOwnProperty.call(input, key)];
      }
      if (Array.isArray(input)) {
        if (typeof key !== 'number') throw new JqRuntimeError('has() key must be a number for arrays', pos);
        return [key >= 0 && key < input.length];
      }
      throw new JqRuntimeError(`${jqTypeOf(input)} has no keys`, pos);
    }
    case 'floor': {
      need(0);
      if (typeof input !== 'number') throw new JqRuntimeError(`${jqTypeOf(input)} cannot be floored`, pos);
      return [Math.floor(input)];
    }
    case 'first':
    case 'last': {
      need(0);
      if (!Array.isArray(input)) throw new JqRuntimeError(`Cannot index ${jqTypeOf(input)} with number`, pos);
      if (input.length === 0) return [null];
      return [name === 'first' ? input[0] : input[input.length - 1]];
    }
    case 'ascii_downcase':
      if (typeof input !== 'string') throw new JqRuntimeError(`${jqTypeOf(input)} is not a string`, pos);
      return [input.replace(/[A-Z]/g, (c) => c.toLowerCase())];
    case 'ascii_upcase':
      if (typeof input !== 'string') throw new JqRuntimeError(`${jqTypeOf(input)} is not a string`, pos);
      return [input.replace(/[a-z]/g, (c) => c.toUpperCase())];
    default:
      throw new JqRuntimeError(`${name}/${args.length} is not defined in this jq subset`, pos);
  }
}

function jqLength(input: JqValue, pos: number): number {
  switch (jqTypeOf(input)) {
    case 'null':
      return 0;
    case 'boolean':
      throw new JqRuntimeError('boolean has no length', pos);
    case 'number':
      return Math.abs(input as number);
    case 'string':
      return Array.from(input as string).length;
    case 'array':
      return (input as JqValue[]).length;
    default:
      return Object.keys(input as JqObject).length;
  }
}

// ---------------------------------------------------------------------------
// `man jq` language reference
// ---------------------------------------------------------------------------

export const JQ_LANGUAGE_DOC: readonly string[] = [
  'A filter maps an input JSON value to a STREAM of output values.',
  'Paths: . (identity), .foo, .foo.bar, .foo[], .[], .[N], .["k"],',
  '.[start:end] (negative bounds count from the end, bounds optional),',
  'and the ? suffix to suppress errors (e.g. .foo? on non-objects).',
  'Combinators: | pipes each result into the next filter, , concatenates',
  'streams, // emits the left results that are not null/false (else right).',
  'Construction: [...] collects a stream into an array, {a: .b, "k": v,',
  'name (shorthand for name: .name), $var (shorthand for var: $var)}.',
  'Operators: + - * / % (arrays concat/subtract, objects merge, strings',
  'repeat/split), == != < <= > >= (jq total order), and or not, and',
  'unary -. Values: numbers, strings with "\\(expr)" interpolation,',
  'true/false/null, $name variables from --arg/--argjson.',
  'Control: if COND then A elif B else C end (else optional -> identity).',
  'Built-ins: length keys keys_unsorted values (non-null) type select(f)',
  'map(f) not empty add min max sort unique reverse tostring tonumber',
  'tojson fromjson join(sep) has(k) floor first last ascii_downcase',
  'ascii_upcase. values filters nulls (select(. != null)).',
  'Flags: -r raw string output, -c compact, -n null input (run once),',
  '-s slurp all inputs into one array, --arg k v, --argjson k v.',
  'Multiple whitespace-separated JSON documents run the filter each time.',
];

// ---------------------------------------------------------------------------
// Command spec
// ---------------------------------------------------------------------------

const JQ_SHORT_FLAGS = new Set(['r', 'c', 'n', 's']);
const JQ_LONG_FLAGS: Readonly<Record<string, string>> = {
  'raw-output': 'r',
  compact: 'c',
  'null-input': 'n',
  slurp: 's',
};

interface JqOptionScan {
  readonly flags: ReadonlySet<string>;
  readonly filter: string | null;
  readonly files: readonly string[];
  readonly errors: readonly string[];
}

/**
 * jq-specific option scan (parseArgs cannot express a positional filter that
 * may legitimately begin with '-' after '--').
 */
function scanJqOptions(args: readonly string[]): JqOptionScan {
  const flags = new Set<string>();
  const errors: string[] = [];
  const files: string[] = [];
  let filter: string | null = null;
  let noMoreOptions = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (noMoreOptions || arg === '-' || arg === '' || !arg.startsWith('-')) {
      if (filter === null) filter = arg;
      else files.push(arg);
      continue;
    }
    if (arg === '--') {
      noMoreOptions = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const canon = JQ_LONG_FLAGS[arg.slice(2)];
      if (canon === undefined) {
        errors.push(`unrecognized option '${arg}'`);
        continue;
      }
      flags.add(canon);
      continue;
    }
    const cluster = arg.slice(1);
    if (filter === null && [...cluster].every((c) => JQ_SHORT_FLAGS.has(c))) {
      for (const c of cluster) flags.add(c);
      continue;
    }
    if (filter === null) {
      errors.push(`unknown option '${arg}' (quote the filter and use '--' when it starts with '-')`);
    } else {
      files.push(arg);
    }
  }
  return { flags, filter, files, errors };
}

interface JqVarScan {
  readonly vars: ReadonlyArray<[string, JqValue]>;
  readonly rest: readonly string[];
}

/** Collects repeatable --arg / --argjson pairs from raw argv. */
function prescanJqVars(ctx: { stderr: (line: string) => void }, args: readonly string[]): JqVarScan | null {
  const vars: [string, JqValue][] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      rest.push(...args.slice(i));
      break;
    }
    if (arg === '--arg' || arg === '--argjson') {
      const name = args[i + 1];
      const value = args[i + 2];
      if (name === undefined || value === undefined) {
        ctx.stderr(`jq: ${arg} requires a name and a value`);
        return null;
      }
      i += 2;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        ctx.stderr(`jq: invalid variable name '${name}'`);
        return null;
      }
      if (arg === '--arg') {
        vars.push([name, value]);
      } else {
        try {
          vars.push([name, new JsonParser(value).parseDocumentStream()[0] ?? null]);
        } catch (thrown) {
          const message = thrown instanceof Error ? thrown.message : String(thrown);
          ctx.stderr(`jq: invalid --argjson value for $${name}: ${message}`);
          return null;
        }
      }
      continue;
    }
    rest.push(arg);
  }
  return { vars, rest };
}

export const jqSpec: CommandSpec = {
  name: 'jq',
  summary:
    'jq-subset JSON processor (-r raw, -c compact, -n null input, -s slurp, --arg vars)',
  usage:
    'jq [-r] [-c] [-n] [-s] [--arg name value] [--argjson name json] filter [file ...]',
  async execute(ctx) {
    const varScan = prescanJqVars(ctx, ctx.args);
    if (varScan === null) return 2;
    const scan = scanJqOptions(varScan.rest);
    for (const e of scan.errors) ctx.stderr(`jq: ${e}`);
    if (scan.errors.length > 0) return 2;

    const raw = scan.flags.has('r');
    const compact = scan.flags.has('c');
    const nullInput = scan.flags.has('n');
    const slurp = scan.flags.has('s');

    const filterSource = scan.filter;
    if (filterSource === null || filterSource === '') {
      ctx.stderr("jq: missing filter (usage: jq 'filter' [file ...])");
      return 2;
    }
    const files = scan.files;

    let filter: JqFilter;
    try {
      filter = parseJqFilter(filterSource);
    } catch (thrown) {
      if (thrown instanceof JqCompileError) {
        ctx.stderr(`jq: compile error (at filter character ${thrown.pos + 1}): ${thrown.message}`);
        return 3;
      }
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      ctx.stderr(`jq: compile error: ${message}`);
      return 3;
    }

    // Assemble the input documents ('-' as a file operand means stdin).
    let documents: JqValue[];
    if (nullInput) {
      documents = [null];
    } else {
      let text: string | null;
      const useStdin = files.length === 0 || (files.length === 1 && files[0] === '-');
      if (useStdin) {
        if (ctx.stdin === null) {
          ctx.stderr('jq: no input (pass files or pipe JSON in)');
          return 2;
        }
        text = ctx.stdin;
      } else {
        const chunks: string[] = [];
        let failed = false;
        for (const given of files) {
          if (given === '-') {
            if (ctx.stdin === null) {
              ctx.stderr('jq: -: no piped input available');
              failed = true;
              continue;
            }
            chunks.push(ctx.stdin);
            continue;
          }
          const abs = resolvePath(ctx.cwd.value, given);
          const res = await ctx.vfs.readNodeBytes(abs);
          if (!res.ok) {
            ctx.stderr(`jq: ${given}: No such file or directory`);
            failed = true;
            continue;
          }
          chunks.push(decodeUtf8(res.value.bytes));
        }
        if (failed) return 2;
        text = chunks.join('\n');
      }
      try {
        documents = new JsonParser(text).parseDocumentStream();
      } catch (thrown) {
        if (thrown instanceof JqCompileError) {
          ctx.stderr(`jq: invalid input JSON: ${thrown.message}`);
          return 2;
        }
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        ctx.stderr(`jq: invalid input JSON: ${message}`);
        return 2;
      }
      if (slurp) documents = [documents];
    }

    const env: JqEnv = { vars: new Map(varScan.vars) };
    let exitCode = 0;
    for (const doc of documents) {
      let results: JqValue[];
      try {
        results = evalJq(filter, doc, env);
      } catch (thrown) {
        if (thrown instanceof JqRuntimeError) {
          ctx.stderr(`jq: error (at filter character ${thrown.pos + 1}): ${thrown.message}`);
          exitCode = 5;
          continue;
        }
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        ctx.stderr(`jq: internal error: ${message}`);
        exitCode = 5;
        continue;
      }
      for (const value of results) {
        if (raw && typeof value === 'string') {
          ctx.stdout(value);
        } else {
          ctx.stdout(compact ? JSON.stringify(value) : JSON.stringify(value, null, 2));
        }
      }
    }
    return exitCode;
  },
};
