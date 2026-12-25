// ============================================================================
// DOCUMENT PIPELINE — template engine (the bind language of compiled reports)
// ----------------------------------------------------------------------------
// A small, real, dependency-free template language (mustache-style-flavored) that
// the report compiler executes over JSON data bindings:
//
//   {{path}}                  interpolation (nested paths, filters, escaped)
//   {{{path}}}                raw interpolation — no entity escaping (trusted,
//                             pre-rendered blocks such as chart embeds)
//   {{#each items as item}}   loop with @index / @first / @last, nested paths,
//   ... {{else}} ... {{/each}} an {{else}} branch for empty / missing sources
//   {{#if path}}              truthiness test, or comparison
//   {{#if path == 'high'}}    (== != > >= < <=; comparand may be a literal or
//   ... {{else}} ... {{/if}}   a second path)
//   {{> partialName}}         partial injection through the registry below
//   {{!-- comment --}}        stripped at parse time
//   {{@index + 1}}            additive arithmetic on the bound value
//   {{../sibling}} {{@root.x}} scope pops and absolute root access
//
// Design notes (WHY):
//   * Data is UNTRUSTED, templates are TRUSTED. Every {{}} interpolation is
//     entity-escaped so a data value can never smuggle markup into the HTML
//     conversion of a compiled report; only {{{raw}}} (used by template
//     authors for pre-rendered blocks) passes through untouched.
//   * Missing paths never abort a document: they render as '' and are
//     collected into a warnings list the compiler surfaces on the job row.
//     Structural errors (unclosed blocks, bad paths) DO fail fast with
//     line:col detail — a typo'd template should never half-render.
//   * Parsed ASTs are memoized on globalThis (HMR-safe, LRU-bounded) because
//     the same template bodies are re-rendered for every compile job.
// ============================================================================

import { domainError, err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** One non-fatal render-time notice (missing path, failed filter, ...). */
export interface TemplateWarning {
  readonly message: string;
  readonly line: number;
  readonly col: number;
}

/** Full render outcome; `renderTemplate` is the output-only projection. */
export interface RenderDetail {
  readonly output: string;
  readonly warnings: TemplateWarning[];
  /** Raw template paths that failed to resolve (deduped, document order). */
  readonly missingPaths: string[];
}

// ---------------------------------------------------------------------------
// AST
// ---------------------------------------------------------------------------

interface NodeBase {
  readonly line: number;
  readonly col: number;
}

interface TextNode extends NodeBase {
  readonly kind: 'text';
  readonly text: string;
}

/** A filter argument literal: string / number / boolean / null. */
export type FilterArg = string | number | boolean | null;

interface FilterCall {
  readonly name: string;
  readonly args: ReadonlyArray<FilterArg>;
  readonly line: number;
  readonly col: number;
}

/** Optional additive arithmetic applied to the bound value before filters. */
interface Arithmetic {
  readonly op: '+' | '-';
  readonly operand: number;
}

interface VarNode extends NodeBase {
  readonly kind: 'var';
  readonly path: string;
  readonly arithmetic: Arithmetic | null;
  readonly filters: ReadonlyArray<FilterCall>;
  /** True for the {{{triple}}} form — skips entity escaping. */
  readonly raw: boolean;
}

interface EachNode extends NodeBase {
  readonly kind: 'each';
  readonly itemsPath: string;
  readonly alias: string;
  readonly body: ReadonlyArray<TemplateNode>;
  readonly elseBody: ReadonlyArray<TemplateNode>;
}

type CompareOp = '==' | '!=' | '>=' | '<=' | '>' | '<';

/** {{#if}} condition: bare path truthiness, or a comparison. */
interface Condition {
  readonly path: string;
  readonly op: CompareOp | null;
  readonly comparand:
    | { readonly kind: 'literal'; readonly value: FilterArg }
    | { readonly kind: 'path'; readonly path: string }
    | null;
}

interface IfNode extends NodeBase {
  readonly kind: 'if';
  readonly cond: Condition;
  readonly thenBody: ReadonlyArray<TemplateNode>;
  readonly elseBody: ReadonlyArray<TemplateNode>;
}

interface PartialNode extends NodeBase {
  readonly kind: 'partial';
  readonly name: string;
}

export type TemplateNode = TextNode | VarNode | EachNode | IfNode | PartialNode;

// ---------------------------------------------------------------------------
// Constants & small helpers
// ---------------------------------------------------------------------------

/** Templates larger than this are rejected before parsing (runaway guard). */
const MAX_TEMPLATE_CHARS = 256 * 1024;
/** Hard cap on iterations of a single {{#each}} (output blowup guard). */
const MAX_EACH_ITERATIONS = 10_000;
/** Partial recursion depth cap ({{> p}} bodies may themselves include {{> p}}). */
const MAX_PARTIAL_DEPTH = 8;
/** Parse-cache capacity (LRU by Map insertion order). */
const PARSE_CACHE_MAX = 64;
/** Cap on collected warnings so a broken dataset cannot flood the job row. */
const MAX_WARNINGS = 200;

const MONTHS: ReadonlyArray<string> = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** Parse error helper — every structural failure carries line:col. */
function parseError(message: string, line: number, col: number): Result<never> {
  return err(
    domainError('DOCUMENT_RENDER_FAILED', `${message} (line ${line}, col ${col})`, {
      details: { line, col },
    }),
  );
}

/** Entities escaped in every non-raw interpolation (data is untrusted). */
export function escapeDocumentText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type Token =
  | (NodeBase & { readonly kind: 'text'; readonly text: string })
  | (NodeBase & { readonly kind: 'expr'; readonly source: string; readonly raw: boolean })
  | (NodeBase & { readonly kind: 'comment' });

/** Computes 1-based line/col for a character index (exact, single pass). */
function positionOf(source: string, index: number): { line: number; col: number } {
  let line = 1;
  let col = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
  }
  return { line, col };
}

/**
 * Split the template into text / expression / comment tokens. Each mustache
 * is paired with its correct closer and carries the position of its OPENING
 * brace so downstream errors point at the tag, not at the closer.
 */
function tokenize(template: string): Result<Token[]> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{{', i);
    if (open === -1) {
      const text = template.slice(i);
      if (text.length > 0) tokens.push({ kind: 'text', text, ...positionOf(template, i) });
      break;
    }
    if (open > i) {
      tokens.push({ kind: 'text', text: template.slice(i, open), ...positionOf(template, i) });
    }
    const pos = positionOf(template, open);

    // Comment: {{!-- ... --}} — removed entirely (whitespace handled below).
    if (template.startsWith('{{!--', open)) {
      const close = template.indexOf('--}}', open + 5);
      if (close === -1) return parseError('unterminated comment {{!-- ... --}}', pos.line, pos.col);
      tokens.push({ kind: 'comment', ...pos });
      i = close + 4;
      continue;
    }

    if (template.startsWith('{{{', open)) {
      const close = template.indexOf('}}}', open + 3);
      if (close === -1) return parseError('unterminated {{{raw}}} expression', pos.line, pos.col);
      const source = template.slice(open + 3, close).trim();
      if (source.length === 0) return parseError('empty {{{raw}}} expression', pos.line, pos.col);
      tokens.push({ kind: 'expr', source, raw: true, ...pos });
      i = close + 3;
      continue;
    }

    const close = template.indexOf('}}', open + 2);
    if (close === -1) return parseError('unterminated {{expression}}', pos.line, pos.col);
    const source = template.slice(open + 2, close).trim();
    if (source.length === 0) return parseError('empty {{}} expression', pos.line, pos.col);
    // Expressions never span lines; a newline here means the closer is a
    // different tag's — failing now gives a far clearer message than letting
    // the path scanner choke on the swallowed markup.
    if (source.includes('\n')) {
      return parseError('unterminated {{expression}} (newline before closing braces)', pos.line, pos.col);
    }
    tokens.push({ kind: 'expr', source, raw: false, ...pos });
    i = close + 2;
  }
  return ok(tokens);
}

// ---------------------------------------------------------------------------
// Standalone-whitespace pass (mustache-style semantics)
// ---------------------------------------------------------------------------
// A block open/close, {{else}} or comment that sits ALONE on its line has its
// own line removed: the whitespace following the tag (through the line's
// newline) and the whitespace preceding the tag on its line are stripped —
// but the newline TERMINATING the previous line always survives, which is
// what makes `{{#each}}\n| {{x}} |\n{{/each}}` emit one row per line.
// Running this on the flat token stream keeps nesting out of it: the
// neighbors of a block tag are always text tokens.

/** Token kinds that participate in standalone-line trimming. */
type Blockish =
  | 'each-open'
  | 'each-close'
  | 'if-open'
  | 'if-close'
  | 'else'
  | 'partial'
  | 'comment';

function classifyBlockish(token: Token): Blockish | null {
  if (token.kind === 'comment') return 'comment';
  if (token.kind !== 'expr' || token.raw) return null;
  const src = token.source;
  if (src === '/each') return 'each-close';
  if (src === '/if') return 'if-close';
  if (src === 'else') return 'else';
  if (src.startsWith('#each ')) return 'each-open';
  if (src.startsWith('#if ')) return 'if-open';
  if (src.startsWith('>')) return 'partial';
  return null;
}

/** True when the text run ends a line and carries only whitespace after it. */
function endsLineAtWhitespace(text: string): boolean {
  return /^[ \t]*$/.test(text.slice(text.lastIndexOf('\n') + 1));
}

/** True when the text run continues the tag's line with only whitespace. */
function continuesLineWithWhitespace(text: string): boolean {
  return /^[ \t]*(\r?\n|$)/.test(text);
}

function trimStandaloneLines(tokens: ReadonlyArray<Token>): Token[] {
  // Pass 1: decide which blockish tokens are standalone (whitespace-only
  // before them on their line AND whitespace-only after them on their line).
  const standalone: boolean[] = new Array<boolean>(tokens.length).fill(false);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || classifyBlockish(token) === null) continue;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const beforeOk =
      prev === undefined || (prev.kind === 'text' && endsLineAtWhitespace(prev.text));
    const afterOk =
      next === undefined || (next.kind === 'text' && continuesLineWithWhitespace(next.text));
    standalone[i] = beforeOk && afterOk;
  }

  // Pass 2: apply the strips to neighboring text runs.
  const kept: Token[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) break;
    if (token.kind !== 'text') {
      kept.push(token);
      continue;
    }
    let text = token.text;
    if (i > 0 && standalone[i - 1] === true) {
      // The standalone tag swallowed the remainder of its own line.
      text = text.replace(/^[ \t]*\r?\n/, '');
    }
    if (i + 1 < tokens.length && standalone[i + 1] === true) {
      // Only same-line trailing whitespace goes — the previous line's
      // terminating newline is the separator the document needs.
      text = text.replace(/[ \t]+$/, '');
    }
    if (text.length > 0) kept.push({ ...token, text });
  }
  // Comments are structure-only: drop them now that trimming is done.
  return kept.filter((t) => t.kind !== 'comment');
}

// ---------------------------------------------------------------------------
// Path scanning
// ---------------------------------------------------------------------------
// Segments produced: '@root', '..', 'this', '@index', '@first', '@last',
// identifiers ([A-Za-z_$][A-Za-z0-9_$-]* — hyphens allowed for JSON keys)
// and array indices (\d+).

const ID_SEGMENT_RE = /^[A-Za-z_$][A-Za-z0-9_$-]*$/;

function scanPath(src: string, line: number, col: number): Result<string[]> {
  const fail = (): Result<never> => parseError(`invalid template path '${src}'`, line, col);

  const segments: string[] = [];
  let rest = src.trim();

  // Leading parent pops: ../../x
  while (rest.startsWith('../')) {
    segments.push('..');
    rest = rest.slice(3);
  }
  if (rest === '..') {
    segments.push('..');
    rest = '';
  }
  if (rest.length === 0) return ok(segments);

  if (rest === '@root') return ok([...segments, '@root']);
  if (rest === '@index' || rest === '@first' || rest === '@last') {
    if (segments.length > 0) return fail();
    return ok([rest]);
  }
  if (rest === 'this') return ok([...segments, 'this']);
  if (rest === '.') {
    if (segments.length > 0) return fail();
    return ok(['this']);
  }
  if (rest.startsWith('@root.')) {
    segments.push('@root');
    rest = rest.slice(6);
  } else if (rest.startsWith('this.')) {
    segments.push('this');
    rest = rest.slice(5);
  } else if (rest.startsWith('.')) {
    // ".field" is "this.field"
    segments.push('this');
    rest = rest.slice(1);
  }

  for (const seg of rest.split('.')) {
    if (seg.length === 0) return fail();
    if (seg === 'this' || seg === '..') return fail();
    if (!ID_SEGMENT_RE.test(seg) && !/^\d+$/.test(seg)) return fail();
    segments.push(seg);
  }
  return ok(segments);
}

// ---------------------------------------------------------------------------
// Expression parsing (inside {{ }})
// ---------------------------------------------------------------------------

/**
 * Split on a delimiter, ignoring delimiters inside single/double quotes.
 * Needed because filter args legitimately contain ',' ':' '|' (e.g.
 * default:'—' or replace:'|':'-').
 */
function splitTopLevel(source: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === '\\' && quote !== null) {
        const next = source[i + 1];
        if (next === quote || next === '\\') {
          current += next;
          i += 1;
          continue;
        }
        current += ch;
        continue;
      }
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === delimiter) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

/** Parse one filter-argument literal (quoted string / number / bool / null). */
function parseFilterArg(raw: string, line: number, col: number): Result<FilterArg> {
  const src = raw.trim();
  if (src.length === 0) return parseError('empty filter argument', line, col);
  if (src.startsWith("'") || src.startsWith('"')) {
    const quote = src[0];
    if (src.length < 2 || !src.endsWith(quote)) {
      return parseError(`unterminated string argument ${src}`, line, col);
    }
    const body = src.slice(1, -1).replace(/\\(['"\\])/g, '$1');
    return ok(body);
  }
  if (src === 'true') return ok(true);
  if (src === 'false') return ok(false);
  if (src === 'null') return ok(null);
  if (/^-?\d+(\.\d+)?$/.test(src)) return ok(Number(src));
  // Barewords are accepted as strings so `default:—` and `sort:desc` work
  // without quoting; the quoted form is for values with , : | or spaces.
  return ok(src);
}

interface VarExpression {
  readonly path: string;
  readonly arithmetic: Arithmetic | null;
  readonly filters: ReadonlyArray<FilterCall>;
}

function parseVarExpression(source: string, line: number, col: number): Result<VarExpression> {
  const parts = splitTopLevel(source, '|').map((p) => p.trim());
  const head = parts[0];
  if (head === undefined || head.length === 0) {
    return parseError('empty expression before first filter', line, col);
  }

  // Optional additive arithmetic: "path + 1" / "path - 2.5". Whitespace is
  // REQUIRED around the operator so hyphenated keys ('risk-1') never
  // misparse as subtraction.
  let pathSrc = head;
  let arithmetic: Arithmetic | null = null;
  const arithMatch = /^(.+?)\s+([+-])\s+(\d+(?:\.\d+)?)$/.exec(head);
  if (arithMatch !== null) {
    const [, pathPart, op, num] = arithMatch;
    if (pathPart !== undefined && op !== undefined && num !== undefined && pathPart.trim().length > 0) {
      pathSrc = pathPart.trim();
      arithmetic = { op: op === '+' ? '+' : '-', operand: Number(num) };
    }
  }

  const pathScan = scanPath(pathSrc, line, col);
  if (!pathScan.ok) return pathScan;

  const filters: FilterCall[] = [];
  for (let f = 1; f < parts.length; f += 1) {
    const raw = parts[f];
    if (raw === undefined || raw.trim().length === 0) {
      return parseError('empty filter (check "|" placement)', line, col);
    }
    const segs = splitTopLevel(raw, ':').map((s) => s.trim());
    const name = segs[0];
    if (name === undefined || name.length === 0 || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name)) {
      return parseError(`invalid filter name in '${raw}'`, line, col);
    }
    const args: FilterArg[] = [];
    for (let a = 1; a < segs.length; a += 1) {
      const parsed = parseFilterArg(segs[a] ?? '', line, col);
      if (!parsed.ok) return parsed;
      args.push(parsed.value);
    }
    filters.push({ name, args, line, col });
  }

  return ok({ path: pathSrc, arithmetic, filters });
}

/** Parse an {{#if}} condition: `path` or `path <op> literal|path`. */
function parseCondition(source: string, line: number, col: number): Result<Condition> {
  const opMatch = /\s*(==|!=|>=|<=|>|<)\s*/.exec(source);
  if (opMatch === null || opMatch.index === 0) {
    const pathScan = scanPath(source, line, col);
    if (!pathScan.ok) return pathScan;
    return ok({ path: source.trim(), op: null, comparand: null });
  }
  const pathSrc = source.slice(0, opMatch.index).trim();
  const op = opMatch[1] as CompareOp;
  const rhs = source.slice(opMatch.index + opMatch[0].length).trim();
  if (rhs.length === 0) {
    return parseError(`comparison '${op}' needs a right-hand side`, line, col);
  }
  const pathScan = scanPath(pathSrc, line, col);
  if (!pathScan.ok) return pathScan;

  // Right-hand side: quoted string / number / boolean / null literal, or a
  // second path. Quoted values are unambiguous; bare words try literal first.
  if (rhs.startsWith("'") || rhs.startsWith('"')) {
    const parsed = parseFilterArg(rhs, line, col);
    if (!parsed.ok) return parsed;
    return ok({ path: pathSrc, op, comparand: { kind: 'literal', value: parsed.value } });
  }
  if (rhs === 'true' || rhs === 'false' || rhs === 'null' || /^-?\d+(\.\d+)?$/.test(rhs)) {
    const literal: FilterArg =
      rhs === 'true' ? true : rhs === 'false' ? false : rhs === 'null' ? null : Number(rhs);
    return ok({ path: pathSrc, op, comparand: { kind: 'literal', value: literal } });
  }
  const rhsScan = scanPath(rhs, line, col);
  if (!rhsScan.ok) return rhsScan;
  return ok({ path: pathSrc, op, comparand: { kind: 'path', path: rhs } });
}

// ---------------------------------------------------------------------------
// Block parser (recursive descent over the flat token stream)
// ---------------------------------------------------------------------------

type Closer = 'each-close' | 'if-close' | 'else';

interface ParseState {
  readonly tokens: ReadonlyArray<Token>;
  index: number;
}

/** Parser-level view of one expr token. */
type ExprKind =
  | { readonly kind: 'each-open'; readonly itemsPath: string; readonly alias: string }
  | { readonly kind: 'if-open'; readonly cond: Condition }
  | { readonly kind: 'each-close' }
  | { readonly kind: 'if-close' }
  | { readonly kind: 'else' }
  | { readonly kind: 'partial'; readonly name: string }
  | { readonly kind: 'var'; readonly expr: VarExpression; readonly raw: boolean };

function classifyExpr(token: Token & { kind: 'expr' }): Result<ExprKind> {
  const { source, line, col } = token;

  if (source.startsWith('#each ')) {
    const spec = source.slice(6).trim();
    const asMatch = /\s+as\s+([A-Za-z_$][A-Za-z0-9_$-]*)\s*$/i.exec(spec);
    const itemsPath = (asMatch !== null ? spec.slice(0, asMatch.index) : spec).trim();
    const alias = asMatch !== null ? (asMatch[1] as string) : 'this';
    if (itemsPath.length === 0) return parseError('#each needs an items path', line, col);
    const scan = scanPath(itemsPath, line, col);
    if (!scan.ok) return scan;
    return ok({ kind: 'each-open', itemsPath, alias });
  }
  if (source.startsWith('#if ')) {
    const cond = parseCondition(source.slice(4), line, col);
    if (!cond.ok) return cond;
    return ok({ kind: 'if-open', cond: cond.value });
  }
  if (source === '/each') return ok({ kind: 'each-close' });
  if (source === '/if') return ok({ kind: 'if-close' });
  if (source === 'else') return ok({ kind: 'else' });
  if (source.startsWith('!')) {
    return parseError('unknown tag — comments are written {{!-- like this --}}', line, col);
  }
  if (source.startsWith('>')) {
    const name = source.slice(1).trim();
    if (!/^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(name)) {
      return parseError(`invalid partial name '${name}'`, line, col);
    }
    return ok({ kind: 'partial', name });
  }
  if (source.startsWith('#')) {
    return parseError(
      `unknown block tag '${source.split(' ')[0]}' (supported: #each, #if)`,
      line,
      col,
    );
  }
  const expr = parseVarExpression(source, line, col);
  if (!expr.ok) return expr;
  return ok({ kind: 'var', expr: expr.value, raw: token.raw });
}

interface ParsedCloser {
  readonly closer: Closer;
  readonly line: number;
  readonly col: number;
}

/**
 * Parse nodes until one of `stop` appears (that token is consumed) or input
 * ends. `expecting` names the open block, and `openLine`/`openCol` locate its
 * opening tag for unclosed-block errors. Nested each/if blocks are handled
 * by the recursion itself; a mismatched closer ({{/if}} while #each is open)
 * is rejected with both positions.
 */
function parseNodes(
  state: ParseState,
  stop: ReadonlyArray<Closer>,
  expecting: string,
  openLine = 0,
  openCol = 0,
): Result<{ nodes: TemplateNode[]; closer: ParsedCloser | null }> {
  const nodes: TemplateNode[] = [];

  while (state.index < state.tokens.length) {
    const token = state.tokens[state.index];
    if (token === undefined) break;

    if (token.kind === 'text') {
      state.index += 1;
      nodes.push({ kind: 'text', text: token.text, line: token.line, col: token.col });
      continue;
    }
    // Comments were stripped by trimStandaloneLines; this branch only exists
    // to convince the type system the remaining token is an expression.
    if (token.kind === 'comment') {
      state.index += 1;
      continue;
    }

    const classified = classifyExpr(token);
    if (!classified.ok) return classified;
    const kind = classified.value;
    state.index += 1;

    switch (kind.kind) {
      case 'var':
        nodes.push({
          kind: 'var',
          path: kind.expr.path,
          arithmetic: kind.expr.arithmetic,
          filters: kind.expr.filters,
          raw: kind.raw,
          line: token.line,
          col: token.col,
        });
        break;

      case 'partial':
        nodes.push({ kind: 'partial', name: kind.name, line: token.line, col: token.col });
        break;

      case 'else': {
        if (!stop.includes('else')) {
          return parseError('{{else}} is only valid inside #each / #if blocks', token.line, token.col);
        }
        return ok({ nodes, closer: { closer: 'else', line: token.line, col: token.col } });
      }

      case 'each-close':
      case 'if-close': {
        const closer: Closer = kind.kind === 'each-close' ? 'each-close' : 'if-close';
        if (!stop.includes(closer)) {
          return parseError(
            `unexpected {{/${closer === 'each-close' ? 'each' : 'if'}}} (no matching open block here)`,
            token.line,
            token.col,
          );
        }
        return ok({ nodes, closer: { closer, line: token.line, col: token.col } });
      }

      case 'each-open': {
        const body = parseNodes(
          state,
          ['each-close', 'else'],
          `#each ${kind.itemsPath}`,
          token.line,
          token.col,
        );
        if (!body.ok) return body;
        let elseBody: TemplateNode[] = [];
        if (body.value.closer !== null && body.value.closer.closer === 'else') {
          const afterElse = parseNodes(
            state,
            ['each-close'],
            `#each ${kind.itemsPath}`,
            token.line,
            token.col,
          );
          if (!afterElse.ok) return afterElse;
          elseBody = afterElse.value.nodes;
        }
        nodes.push({
          kind: 'each',
          itemsPath: kind.itemsPath,
          alias: kind.alias,
          body: body.value.nodes,
          elseBody,
          line: token.line,
          col: token.col,
        });
        break;
      }

      case 'if-open': {
        const body = parseNodes(state, ['if-close', 'else'], '#if', token.line, token.col);
        if (!body.ok) return body;
        let elseBody: TemplateNode[] = [];
        if (body.value.closer !== null && body.value.closer.closer === 'else') {
          const afterElse = parseNodes(state, ['if-close'], '#if', token.line, token.col);
          if (!afterElse.ok) return afterElse;
          elseBody = afterElse.value.nodes;
        }
        nodes.push({
          kind: 'if',
          cond: kind.cond,
          thenBody: body.value.nodes,
          elseBody,
          line: token.line,
          col: token.col,
        });
        break;
      }
    }
  }

  if (stop.length > 0) {
    return parseError(
      `unclosed block ${expecting} (opened at line ${openLine}, col ${openCol})`,
      openLine,
      openCol,
    );
  }
  return ok({ nodes, closer: null });
}

function parseTemplate(template: string): Result<TemplateNode[]> {
  if (template.length > MAX_TEMPLATE_CHARS) {
    return err(
      domainError('INVALID_INPUT', `template exceeds ${MAX_TEMPLATE_CHARS} characters`, {
        details: { chars: template.length },
      }),
    );
  }
  const tokens = tokenize(template);
  if (!tokens.ok) return tokens;
  const state: ParseState = { tokens: trimStandaloneLines(tokens.value), index: 0 };
  const parsed = parseNodes(state, [], '');
  if (!parsed.ok) return parsed;
  return ok(parsed.value.nodes);
}

// ---------------------------------------------------------------------------
// AST parse cache (globalThis singleton — HMR-safe, insertion-order LRU)
// ---------------------------------------------------------------------------

interface TemplateGlobal {
  __documentsTemplateAstCache?: Map<string, Result<TemplateNode[]>>;
}

const templateGlobal = globalThis as unknown as TemplateGlobal;

function astCache(): Map<string, Result<TemplateNode[]>> {
  templateGlobal.__documentsTemplateAstCache ??= new Map();
  return templateGlobal.__documentsTemplateAstCache;
}

function parseCached(template: string): Result<TemplateNode[]> {
  const cache = astCache();
  const hit = cache.get(template);
  if (hit !== undefined) {
    // Refresh insertion order so eviction removes the least-useful entry.
    cache.delete(template);
    cache.set(template, hit);
    return hit;
  }
  const parsed = parseTemplate(template);
  if (cache.size >= PARSE_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (!oldest.done && oldest.value !== undefined) cache.delete(oldest.value);
  }
  cache.set(template, parsed);
  return parsed;
}

// ---------------------------------------------------------------------------
// Filters (36, all fully implemented)
// ---------------------------------------------------------------------------
// Convention: filters receive the RAW bound value (post-arithmetic). The
// "missing-aware" formatting filters map undefined/null -> '' so chains like
// `{{x | date | default:'pending'}}` degrade gracefully instead of dying at
// the first link. Semantically wrong usage (avg of nothing, upper of an
// object) raises FilterError, which the renderer converts into a warning.

class FilterError extends Error {}

function failFilter(reason: string): never {
  throw new FilterError(reason);
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null;
}

/**
 * Missing OR blank ('' / whitespace-only). Form and spreadsheet-derived data
 * legitimately carries empty strings for "no value"; the missing-aware
 * formatting filters treat blanks like absences so `| default:'—'` chains
 * behave identically for both.
 */
function isBlank(value: unknown): boolean {
  return isMissing(value) || (typeof value === 'string' && value.trim() === '');
}

function toText(value: unknown, filterName: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  failFilter(`${filterName} requires a text value`);
}

function toNumber(value: unknown, filterName: string): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) failFilter(`${filterName} requires a finite number`);
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  failFilter(`${filterName} requires a number`);
}

function needStringArg(args: ReadonlyArray<FilterArg>, index: number, name: string, fallback: string): string {
  const arg = args[index];
  if (arg === undefined) return fallback;
  if (typeof arg !== 'string') failFilter(`${name} argument ${index + 1} must be a string`);
  return arg;
}

function needNumberArg(args: ReadonlyArray<FilterArg>, index: number, name: string, fallback: number): number {
  const arg = args[index];
  if (arg === undefined) return fallback;
  if (typeof arg !== 'number' || !Number.isFinite(arg)) failFilter(`${name} argument must be a number`);
  return arg;
}

function asArray(value: unknown, filterName: string): ReadonlyArray<unknown> {
  if (isMissing(value)) return [];
  if (Array.isArray(value)) return value;
  failFilter(`${filterName} requires an array`);
}

function numericArray(value: unknown, filterName: string): number[] {
  return asArray(value, filterName).map((item) => {
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (typeof item === 'string' && item.trim() !== '' && Number.isFinite(Number(item))) return Number(item);
    failFilter(`${filterName} found a non-numeric item`);
  });
}

/** Group the integer part of a decimal string with thousands separators. */
function groupThousands(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Locale-independent number formatting with optional fixed decimals. */
function formatNumberValue(n: number, decimals?: number): string {
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const fixed = decimals !== undefined ? abs.toFixed(decimals) : String(abs);
  const [intPart, fracPart] = fixed.split('.');
  const grouped = groupThousands(intPart ?? '0');
  return fracPart !== undefined ? `${sign}${grouped}.${fracPart}` : `${sign}${grouped}`;
}

/** Strict-ish ISO/epoch date parser; returns UTC ms or null (no rollover). */
function parseDateValue(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value; // epoch ms
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value.trim());
  if (m === null) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hours = m[4] !== undefined ? Number(m[4]) : 0;
  const minutes = m[5] !== undefined ? Number(m[5]) : 0;
  const seconds = m[6] !== undefined ? Number(m[6]) : 0;
  const ms = Date.UTC(year, month - 1, day, hours, minutes, seconds);
  // Round-trip check rejects impossible dates (2025-02-31 would roll over).
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

function formatDate(ms: number, withTime: boolean): string {
  const d = new Date(ms);
  const date = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  if (!withTime) return date;
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${date}, ${hh}:${mm} UTC`;
}

/** Stringify one primitive for array joins (objects become JSON). */
function primitiveText(value: unknown): string {
  if (isMissing(value)) return '';
  if (typeof value === 'object') return JSON.stringify(value) ?? '';
  return String(value);
}

type FilterFn = (input: unknown, args: ReadonlyArray<FilterArg>) => unknown;

const FILTERS: Readonly<Record<string, FilterFn>> = {
  // ---- text case -------------------------------------------------------
  upper: (v) => (isBlank(v) ? '' : toText(v, 'upper').toUpperCase()),
  lower: (v) => (isBlank(v) ? '' : toText(v, 'lower').toLowerCase()),
  capitalize: (v) => {
    if (isBlank(v)) return '';
    const text = toText(v, 'capitalize');
    return text.length === 0 ? '' : (text[0] as string).toUpperCase() + text.slice(1).toLowerCase();
  },
  title: (v) => {
    if (isBlank(v)) return '';
    return toText(v, 'title')
      .split(/\s+/)
      .map((word) => (word.length === 0 ? word : (word[0] as string).toUpperCase() + word.slice(1).toLowerCase()))
      .join(' ');
  },
  trim: (v) => (isBlank(v) ? '' : toText(v, 'trim').trim()),

  // ---- dates -----------------------------------------------------------
  date: (v) => {
    if (isBlank(v)) return '';
    const ms = parseDateValue(v);
    if (ms === null) failFilter('date requires an ISO date string or epoch ms');
    return formatDate(ms, false);
  },
  datetime: (v) => {
    if (isBlank(v)) return '';
    const ms = parseDateValue(v);
    if (ms === null) failFilter('datetime requires an ISO date string or epoch ms');
    return formatDate(ms, true);
  },

  // ---- numbers ---------------------------------------------------------
  number: (v, args) => {
    if (isBlank(v)) return '';
    const decimals = args.length > 0 ? needNumberArg(args, 0, 'number', 0) : undefined;
    return formatNumberValue(toNumber(v, 'number'), decimals);
  },
  currency: (v, args) => {
    if (isBlank(v)) return '';
    const prefix = needStringArg(args, 0, 'currency', '$');
    const n = toNumber(v, 'currency');
    const sign = n < 0 ? '-' : '';
    return `${sign}${prefix}${formatNumberValue(Math.abs(n), 2)}`;
  },
  pct: (v, args) => {
    if (isBlank(v)) return '';
    const decimals = needNumberArg(args, 0, 'pct', 1);
    const scaled = toNumber(v, 'pct') * 100;
    let text = scaled.toFixed(decimals);
    // Trim trailing zeros so 87.0% renders as 87% — documents read better.
    if (text.includes('.')) text = text.replace(/\.?0+$/, '');
    return `${text}%`;
  },
  round: (v, args) => {
    if (isBlank(v)) return '';
    const decimals = needNumberArg(args, 0, 'round', 0);
    const factor = 10 ** decimals;
    return Math.round(toNumber(v, 'round') * factor) / factor;
  },
  abs: (v) => (isBlank(v) ? '' : Math.abs(toNumber(v, 'abs'))),
  floor: (v) => (isBlank(v) ? '' : Math.floor(toNumber(v, 'floor'))),
  ceil: (v) => (isBlank(v) ? '' : Math.ceil(toNumber(v, 'ceil'))),

  // ---- text shaping ----------------------------------------------------
  truncate: (v, args) => {
    if (isBlank(v)) return '';
    const max = needNumberArg(args, 0, 'truncate', 80);
    const text = toText(v, 'truncate');
    if (text.length <= max) return text;
    return `${text.slice(0, Math.max(0, max - 1))}…`;
  },
  default: (v, args) => {
    const fallback = needStringArg(args, 0, 'default', '—');
    return isMissing(v) || v === '' ? fallback : v;
  },
  replace: (v, args) => {
    if (isBlank(v)) return '';
    const from = needStringArg(args, 0, 'replace', '');
    const to = needStringArg(args, 1, 'replace', '');
    if (from === '') failFilter('replace needs a non-empty search string');
    // split/join — the search string is literal, never a regex.
    return toText(v, 'replace').split(from).join(to);
  },
  join: (v, args) => {
    if (isBlank(v)) return '';
    const sep = needStringArg(args, 0, 'join', ', ');
    return asArray(v, 'join').map(primitiveText).join(sep);
  },
  json: (v) => JSON.stringify(v) ?? 'null',
  yesno: (v, args) => {
    const yes = needStringArg(args, 0, 'yesno', 'Yes');
    const no = needStringArg(args, 1, 'yesno', 'No');
    if (typeof v !== 'boolean') failFilter('yesno requires a boolean');
    return v ? yes : no;
  },
  pluralize: (v, args) => {
    if (isBlank(v)) return '';
    const one = needStringArg(args, 0, 'pluralize', 'item');
    const many = needStringArg(args, 1, 'pluralize', 'items');
    return toNumber(v, 'pluralize') === 1 ? one : many;
  },

  // ---- arrays ----------------------------------------------------------
  first: (v) => {
    if (isBlank(v)) return '';
    if (typeof v === 'string') return v.length > 0 ? (v[0] as string) : '';
    const arr = asArray(v, 'first');
    return arr.length > 0 ? (arr[0] as unknown) : '';
  },
  last: (v) => {
    if (isBlank(v)) return '';
    if (typeof v === 'string') return v.length > 0 ? (v[v.length - 1] as string) : '';
    const arr = asArray(v, 'last');
    return arr.length > 0 ? (arr[arr.length - 1] as unknown) : '';
  },
  length: (v) => {
    if (isMissing(v)) return 0;
    if (Array.isArray(v) || typeof v === 'string') return v.length;
    if (v !== null && typeof v === 'object') return Object.keys(v).length;
    failFilter('length requires an array, string or object');
  },
  sort: (v, args) => {
    const direction = needStringArg(args, 0, 'sort', 'asc');
    if (direction !== 'asc' && direction !== 'desc') {
      failFilter("sort direction must be 'asc' or 'desc'");
    }
    const arr = [...asArray(v, 'sort')];
    const allNumeric = arr.every(
      (item) =>
        typeof item === 'number' ||
        (typeof item === 'string' && item.trim() !== '' && Number.isFinite(Number(item))),
    );
    if (arr.length > 0) {
      if (allNumeric) {
        arr.sort((a, b) => Number(a) - Number(b));
      } else if (arr.every((item) => typeof item === 'string')) {
        arr.sort((a, b) => (a as string).localeCompare(b as string));
      } else {
        failFilter('sort requires all numbers or all strings');
      }
    }
    return direction === 'desc' ? arr.reverse() : arr;
  },
  reverse: (v) => {
    if (typeof v === 'string') return [...v].reverse().join('');
    return [...asArray(v, 'reverse')].reverse();
  },
  unique: (v) => {
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const item of asArray(v, 'unique')) {
      const key = typeof item === 'object' && item !== null ? (JSON.stringify(item) ?? '') : String(item);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  },
  compact: (v) =>
    asArray(v, 'compact').filter((item) => item !== null && item !== undefined && item !== ''),
  take: (v, args) => {
    const n = needNumberArg(args, 0, 'take', 10);
    if (typeof v === 'string') return v.slice(0, Math.max(0, Math.floor(n)));
    return asArray(v, 'take').slice(0, Math.max(0, Math.floor(n)));
  },
  sum: (v) => numericArray(v, 'sum').reduce((acc, n) => acc + n, 0),
  avg: (v) => {
    const nums = numericArray(v, 'avg');
    if (nums.length === 0) failFilter('avg of an empty collection');
    return nums.reduce((acc, n) => acc + n, 0) / nums.length;
  },
  min: (v) => {
    const nums = numericArray(v, 'min');
    if (nums.length === 0) failFilter('min of an empty collection');
    return Math.min(...nums);
  },
  max: (v) => {
    const nums = numericArray(v, 'max');
    if (nums.length === 0) failFilter('max of an empty collection');
    return Math.max(...nums);
  },
  pluck: (v, args) => {
    const field = needStringArg(args, 0, 'pluck', '');
    if (field === '') failFilter('pluck needs a field name');
    const out: unknown[] = [];
    for (const item of asArray(v, 'pluck')) {
      if (typeof item !== 'object' || item === null) failFilter('pluck requires an array of objects');
      const record = item as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(record, field)) out.push(record[field]);
    }
    return out;
  },

  // ---- objects ---------------------------------------------------------
  keys: (v) => {
    if (isMissing(v)) return [];
    if (typeof v !== 'object' || v === null || Array.isArray(v)) failFilter('keys requires an object');
    return Object.keys(v);
  },
  values: (v) => {
    if (isMissing(v)) return [];
    if (typeof v !== 'object' || v === null || Array.isArray(v)) failFilter('values requires an object');
    return Object.values(v);
  },
};

/** Filter names in registration order (documentation / introspection surface). */
export const TEMPLATE_FILTER_NAMES: ReadonlyArray<string> = Object.keys(FILTERS);

// ---------------------------------------------------------------------------
// Path resolution (scope stack)
// ---------------------------------------------------------------------------

interface EachScope {
  readonly kind: 'each';
  readonly alias: string;
  readonly item: unknown;
  readonly index: number;
  readonly isFirst: boolean;
  readonly isLast: boolean;
}

type Scope = { readonly kind: 'root' } | EachScope;

interface PathResolution {
  readonly found: boolean;
  readonly value: unknown;
}

/** Walk one property/index step; own-properties only (no prototype leaks). */
function walkSegment(value: unknown, segment: string): PathResolution {
  if (isMissing(value)) return { found: false, value: undefined };
  if (segment === 'length' && (Array.isArray(value) || typeof value === 'string')) {
    return { found: true, value: value.length };
  }
  if (Array.isArray(value)) {
    if (/^\d+$/.test(segment)) {
      const index = Number(segment);
      if (index >= 0 && index < value.length) return { found: true, value: value[index] };
    }
    return { found: false, value: undefined };
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // '__proto__' / 'constructor' are never legitimate data keys in JSON
    // payloads; refusing them keeps templates off the prototype chain.
    if (
      segment !== '__proto__' &&
      segment !== 'constructor' &&
      Object.prototype.hasOwnProperty.call(record, segment)
    ) {
      const prop = record[segment];
      return prop === undefined ? { found: false, value: undefined } : { found: true, value: prop };
    }
  }
  return { found: false, value: undefined };
}

function walkChain(base: unknown, segments: ReadonlyArray<string>): PathResolution {
  let current: unknown = base;
  for (const segment of segments) {
    const step = walkSegment(current, segment);
    if (!step.found) return step;
    current = step.value;
  }
  return { found: true, value: current };
}

/** Scope index after `pops` parent pops, clamped into the stack. */
function poppedIndex(scopes: ReadonlyArray<Scope>, pops: number): number {
  return Math.max(0, Math.min(scopes.length - 1, scopes.length - 1 - pops));
}

function resolveSegments(
  rootData: Record<string, unknown>,
  scopes: ReadonlyArray<Scope>,
  segments: ReadonlyArray<string>,
): PathResolution {
  if (segments.length === 0) return { found: true, value: rootData };

  const first = segments[0];
  if (first === undefined) return { found: false, value: undefined };

  // @root.x — absolute access regardless of loop depth.
  if (first === '@root') {
    return walkChain(rootData, segments.slice(1));
  }

  // @index / @first / @last — innermost each scope.
  if (first === '@index' || first === '@first' || first === '@last') {
    for (let s = scopes.length - 1; s >= 0; s -= 1) {
      const scope = scopes[s];
      if (scope !== undefined && scope.kind === 'each') {
        if (first === '@index') return { found: true, value: scope.index };
        if (first === '@first') return { found: true, value: scope.isFirst };
        return { found: true, value: scope.isLast };
      }
    }
    return { found: false, value: undefined };
  }

  let pops = 0;
  while (segments[pops] === '..') pops += 1;
  const rest = segments.slice(pops);
  const depthIndex = poppedIndex(scopes, pops);

  // Bare '..' / '../..' — the item (or root data) at the popped depth.
  if (rest.length === 0) {
    const scope = scopes[depthIndex];
    if (scope !== undefined && scope.kind === 'each') return { found: true, value: scope.item };
    return { found: true, value: rootData };
  }

  const head = rest[0];
  if (head === undefined) return { found: false, value: undefined };

  // 'this' / '.' — the current item at the popped depth.
  if (head === 'this') {
    const scope = scopes[depthIndex];
    const base = scope !== undefined && scope.kind === 'each' ? scope.item : rootData;
    return walkChain(base, rest.slice(1));
  }

  // Alias binding: innermost each scope at-or-above the popped depth whose
  // alias matches the head segment.
  for (let s = depthIndex; s >= 0; s -= 1) {
    const scope = scopes[s];
    if (scope !== undefined && scope.kind === 'each' && scope.alias === head) {
      return walkChain(scope.item, rest.slice(1));
    }
  }

  // Implicit 'this' scope: inside {{#each}} blocks without an explicit
  // alias, bare identifiers resolve against the current item FIRST (inner
  // wins), then fall back to root data. Report templates routinely use
  // root-level constants ({{period}}) inside loops; requiring @root for
  // every one of them would hurt readability more than the shadowing risk.
  for (let s = depthIndex; s >= 0; s -= 1) {
    const scope = scopes[s];
    if (scope === undefined || scope.kind !== 'each' || scope.alias !== 'this') continue;
    const step = walkSegment(scope.item, head);
    if (step.found) return walkChain(step.value, rest.slice(1));
  }
  return walkChain(rootData, rest);
}

/**
 * Resolve a raw path string ('a.b.0.c', '../x', '@index') against the scope
 * stack. Paths were validated by scanPath at parse time, so re-scanning can
 * never fail here; the guard exists purely for exhaustiveness.
 */
function resolvePath(
  rootData: Record<string, unknown>,
  scopes: ReadonlyArray<Scope>,
  path: string,
): PathResolution {
  const scan = scanPath(path, 0, 0);
  if (!scan.ok) return { found: false, value: undefined };
  return resolveSegments(rootData, scopes, scan.value);
}

/**
 * Resolve a path against the ROOT data only (no loop scopes) — the shared
 * binding probe used by the compiler to check requiredPaths before a render.
 * Same semantics as template resolution: own properties only, array indices,
 * and .length on arrays/strings.
 */
export function resolveDataPath(
  data: Record<string, unknown>,
  path: string,
): PathResolution {
  const scan = scanPath(path, 0, 0);
  if (!scan.ok) return { found: false, value: undefined };
  return resolveSegments(data, [{ kind: 'root' }], scan.value);
}

// ---------------------------------------------------------------------------
// Value stringification & truthiness
// ---------------------------------------------------------------------------

interface Stringified {
  readonly text: string;
  /** Set when the value shape is wrong for direct interpolation. */
  readonly warning: string | null;
}

function stringifyValue(value: unknown): Stringified {
  if (isMissing(value)) return { text: '', warning: null };
  if (typeof value === 'string') return { text: value, warning: null };
  if (typeof value === 'number') return { text: formatNumberValue(value), warning: null };
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false', warning: null };
  if (Array.isArray(value)) return { text: value.map(primitiveText).join(','), warning: null };
  return {
    text: '',
    warning: 'object value interpolated directly — pipe through json or iterate with #each',
  };
}

/** Document truthiness: null, '', false, 0, NaN and empties are falsy. */
function isTruthy(value: unknown): boolean {
  if (isMissing(value) || value === '' || value === false) return false;
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

interface RenderState {
  readonly warnings: TemplateWarning[];
  readonly missingPaths: string[];
  readonly missingSeen: Set<string>;
  partialDepth: number;
}

function warn(state: RenderState, message: string, line: number, col: number): void {
  if (state.warnings.length >= MAX_WARNINGS) return;
  state.warnings.push({ message, line, col });
}

function applyFilters(
  state: RenderState,
  value: unknown,
  filters: ReadonlyArray<FilterCall>,
): { value: unknown; failed: boolean } {
  let current = value;
  for (const filter of filters) {
    const fn = FILTERS[filter.name];
    if (fn === undefined) {
      warn(state, `unknown filter '${filter.name}'`, filter.line, filter.col);
      return { value: undefined, failed: true };
    }
    try {
      current = fn(current, filter.args);
    } catch (thrown) {
      if (thrown instanceof FilterError) {
        warn(state, `filter '${filter.name}' failed: ${thrown.message}`, filter.line, filter.col);
        return { value: undefined, failed: true };
      }
      throw thrown;
    }
  }
  return { value: current, failed: false };
}

function renderNodes(
  nodes: ReadonlyArray<TemplateNode>,
  rootData: Record<string, unknown>,
  scopes: Scope[],
  state: RenderState,
  out: string[],
): void {
  for (const node of nodes) {
    switch (node.kind) {
      case 'text': {
        out.push(node.text);
        break;
      }

      case 'var': {
        const resolution = resolvePath(rootData, scopes, node.path);
        if (!resolution.found) {
          warn(state, `missing path '${node.path}'`, node.line, node.col);
          if (!state.missingSeen.has(node.path)) {
            state.missingSeen.add(node.path);
            state.missingPaths.push(node.path);
          }
          // Missing paths still run the filter chain so `default:` can
          // supply a fallback rather than blanking the slot.
        }
        let value: unknown = resolution.value;

        if (node.arithmetic !== null) {
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            warn(
              state,
              `arithmetic '${node.arithmetic.op}' needs a numeric value for '${node.path}'`,
              node.line,
              node.col,
            );
            break;
          }
          value =
            node.arithmetic.op === '+'
              ? value + node.arithmetic.operand
              : value - node.arithmetic.operand;
        }

        const filtered = applyFilters(state, value, node.filters);
        if (filtered.failed) break;
        const stringified = stringifyValue(filtered.value);
        if (stringified.warning !== null) {
          warn(state, `'${node.path}': ${stringified.warning}`, node.line, node.col);
          break;
        }
        out.push(node.raw ? stringified.text : escapeDocumentText(stringified.text));
        break;
      }

      case 'each': {
        const resolution = resolvePath(rootData, scopes, node.itemsPath);
        if (!resolution.found) {
          warn(state, `each source '${node.itemsPath}' is missing`, node.line, node.col);
          renderNodes(node.elseBody, rootData, scopes, state, out);
          break;
        }
        const source = resolution.value;
        if (typeof source === 'object' && source !== null && !Array.isArray(source)) {
          warn(
            state,
            `each source '${node.itemsPath}' is an object, not an array`,
            node.line,
            node.col,
          );
          renderNodes(node.elseBody, rootData, scopes, state, out);
          break;
        }
        // Non-array scalars iterate once (mustache-style semantics) so a single
        // record works without hand-wrapping it in an array.
        const items: ReadonlyArray<unknown> = Array.isArray(source) ? source : [source];
        if (items.length === 0) {
          renderNodes(node.elseBody, rootData, scopes, state, out);
          break;
        }
        const capped = items.slice(0, MAX_EACH_ITERATIONS);
        if (capped.length < items.length) {
          warn(
            state,
            `each '${node.itemsPath}' truncated at ${MAX_EACH_ITERATIONS} items`,
            node.line,
            node.col,
          );
        }
        for (let i = 0; i < capped.length; i += 1) {
          const item = capped[i];
          scopes.push({
            kind: 'each',
            alias: node.alias,
            item,
            index: i,
            isFirst: i === 0,
            isLast: i === capped.length - 1,
          });
          try {
            renderNodes(node.body, rootData, scopes, state, out);
          } finally {
            scopes.pop();
          }
        }
        break;
      }

      case 'if': {
        const truthy = evalCondition(node.cond, rootData, scopes);
        renderNodes(truthy ? node.thenBody : node.elseBody, rootData, scopes, state, out);
        break;
      }

      case 'partial': {
        const body = getPartial(node.name);
        if (body === null) {
          warn(state, `unknown partial '${node.name}'`, node.line, node.col);
          break;
        }
        if (state.partialDepth >= MAX_PARTIAL_DEPTH) {
          warn(
            state,
            `partial '${node.name}' exceeded recursion depth ${MAX_PARTIAL_DEPTH}`,
            node.line,
            node.col,
          );
          break;
        }
        const parsed = parseCached(body);
        if (!parsed.ok) {
          warn(
            state,
            `partial '${node.name}' failed to parse: ${parsed.error.message}`,
            node.line,
            node.col,
          );
          break;
        }
        state.partialDepth += 1;
        try {
          // Partials inherit the caller's scope stack (context flows in).
          renderNodes(parsed.value, rootData, scopes, state, out);
        } finally {
          state.partialDepth -= 1;
        }
        break;
      }
    }
  }
}

/**
 * Evaluate an {{#if}} condition. Condition probes are deliberately NOT
 * warnings — testing a path that may legitimately be absent is control flow,
 * not a data bug (unlike interpolation, where a missing path is information
 * the author needs to see).
 */
function evalCondition(
  cond: Condition,
  rootData: Record<string, unknown>,
  scopes: ReadonlyArray<Scope>,
): boolean {
  const left = resolvePath(rootData, scopes, cond.path);
  const leftValue = left.found ? left.value : undefined;

  if (cond.op === null || cond.comparand === null) return isTruthy(leftValue);

  let rightValue: unknown;
  if (cond.comparand.kind === 'literal') {
    rightValue = cond.comparand.value;
  } else {
    const right = resolvePath(rootData, scopes, cond.comparand.path);
    rightValue = right.found ? right.value : undefined;
  }

  if (cond.op === '==' || cond.op === '!=') {
    const equal = looseEqual(leftValue, rightValue);
    return cond.op === '==' ? equal : !equal;
  }

  // Ordering comparisons: numeric when both sides coerce, else lexicographic.
  const leftNum = Number(leftValue);
  const rightNum = Number(rightValue);
  const bothNumeric =
    !isMissing(leftValue) && !isMissing(rightValue) &&
    leftValue !== '' && rightValue !== '' &&
    Number.isFinite(leftNum) && Number.isFinite(rightNum);
  if (bothNumeric) {
    if (cond.op === '>') return leftNum > rightNum;
    if (cond.op === '>=') return leftNum >= rightNum;
    if (cond.op === '<') return leftNum < rightNum;
    return leftNum <= rightNum;
  }
  const leftText = isMissing(leftValue) ? '' : String(leftValue);
  const rightText = isMissing(rightValue) ? '' : String(rightValue);
  if (cond.op === '>') return leftText > rightText;
  if (cond.op === '>=') return leftText >= rightText;
  if (cond.op === '<') return leftText < rightText;
  return leftText <= rightText;
}

/** Principled loose equality: same-type strict, number/string numeric, else stringly. */
function looseEqual(a: unknown, b: unknown): boolean {
  if (isMissing(a)) return isMissing(b);
  if (isMissing(b)) return false;
  if (typeof a === typeof b) {
    if (typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
    return a === b;
  }
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && Number.isFinite(Number(b))) {
    return a === Number(b);
  }
  if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && Number.isFinite(Number(a))) {
    return Number(a) === b;
  }
  return String(a) === String(b);
}

// ---------------------------------------------------------------------------
// Partials registry (globalThis singleton — survives HMR reloads)
// ---------------------------------------------------------------------------

interface PartialGlobal {
  __documentsPartials?: Map<string, string>;
}

const partialGlobal = globalThis as unknown as PartialGlobal;

function partials(): Map<string, string> {
  partialGlobal.__documentsPartials ??= new Map();
  return partialGlobal.__documentsPartials;
}

/** Built-in partials available to every template (registered once, below).
 * Bodies intentionally start WITHOUT a leading newline: the standalone
 * whitespace pass guarantees the partial begins on a fresh line. */
const BUILTIN_PARTIALS: Readonly<Record<string, string>> = {
  docFooter:
    '---\n\n_Prepared with the document pipeline — data-bound, reproducible, version-stamped._\n',
  confidentiality:
    '> **Confidential** — this document contains commercially sensitive terms.\n> Distribution is limited to the named review committee; do not forward.\n',
  dataProvenance:
    '_Data provenance: every figure in this document is bound from the structured dataset recorded on the originating DocumentJob row._\n',
};

/** Register (or replace) a partial body by name. */
export function registerPartial(name: string, body: string): void {
  partials().set(name, body);
}

/** Look up a partial body; null when unregistered. */
export function getPartial(name: string): string | null {
  return partials().get(name) ?? null;
}

for (const [name, body] of Object.entries(BUILTIN_PARTIALS)) {
  registerPartial(name, body);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Render a template with full diagnostics. Missing paths and failing filters
 * degrade to '' plus warnings; structural template errors return err with
 * DOCUMENT_RENDER_FAILED and line:col details.
 */
export function renderTemplateDetailed(
  template: string,
  data: Record<string, unknown>,
): Result<RenderDetail> {
  const parsed = parseCached(template);
  if (!parsed.ok) return parsed;

  const state: RenderState = {
    warnings: [],
    missingPaths: [],
    missingSeen: new Set<string>(),
    partialDepth: 0,
  };
  const out: string[] = [];
  try {
    renderNodes(parsed.value, data, [{ kind: 'root' }], state, out);
  } catch (thrown) {
    // Renderer crashes must surface as domain errors, never as exceptions.
    return err(
      domainError(
        'DOCUMENT_RENDER_FAILED',
        `renderer crashed: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
      ),
    );
  }
  return ok({
    output: out.join(''),
    warnings: state.warnings,
    missingPaths: state.missingPaths,
  });
}

/** Render a template to its output string (warnings are dropped here). */
export function renderTemplate(template: string, data: Record<string, unknown>): Result<string> {
  const detail = renderTemplateDetailed(template, data);
  return detail.ok ? ok(detail.value.output) : detail;
}

/**
 * Static analysis: every root-relative path the template can reference,
 * resolved through each-alias bindings (loop bodies report 'metrics.*.name').
 * The compiler compares this list against job data to reject bad payloads
 * early and to tell optional bindings from hard requirements.
 */
export function validateTemplate(template: string): Result<string[]> {
  const parsed = parseCached(template);
  if (!parsed.ok) return parsed;

  const referenced = new Set<string>();
  const visiting = new Set<string>();
  type Frame = { alias: string; basePath: string[] };

  /** Resolve a path to its root-relative form given the alias stack. */
  const staticResolve = (path: string, frames: ReadonlyArray<Frame>): string[] | null => {
    const scan = scanPath(path, 0, 0);
    if (!scan.ok) return null;
    const segments = scan.value;
    if (segments.length === 0) return [];
    const first = segments[0];
    if (first === undefined) return null;
    if (first === '@index' || first === '@first' || first === '@last') return null;
    if (first === '@root') return segments.slice(1);

    let pops = 0;
    while (segments[pops] === '..') pops += 1;
    const rest = segments.slice(pops);
    const frameIndex = Math.max(0, Math.min(frames.length - 1, frames.length - 1 - pops));
    if (rest.length === 0) return frames[frameIndex]?.basePath ?? [];

    const head = rest[0];
    if (head === undefined) return null;
    if (head === 'this') {
      const frame = frames[frameIndex];
      return [...(frame?.basePath ?? []), '*', ...rest.slice(1)];
    }
    for (let i = frameIndex; i >= 0; i -= 1) {
      const frame = frames[i];
      if (frame !== undefined && frame.alias === head) {
        return [...frame.basePath, '*', ...rest.slice(1)];
      }
    }
    // Bare identifier inside an implicit-'this' loop: the runtime resolves
    // against the current item first, so report the wildcard form. (If the
    // item lacks the field the runtime falls back to a root key — the
    // template's explicit requiredPaths list is the authoritative gate.)
    for (let i = frameIndex; i >= 0; i -= 1) {
      const frame = frames[i];
      if (frame !== undefined && frame.alias === 'this') {
        return [...frame.basePath, '*', ...rest];
      }
    }
    return rest;
  };

  const addPath = (path: string[] | null): void => {
    if (path !== null && path.length > 0) referenced.add(path.join('.'));
  };

  const walk = (nodes: ReadonlyArray<TemplateNode>, frames: ReadonlyArray<Frame>): void => {
    for (const node of nodes) {
      switch (node.kind) {
        case 'text':
          break;
        case 'var':
          addPath(staticResolve(node.path, frames));
          break;
        case 'each': {
          const itemsPath = staticResolve(node.itemsPath, frames);
          addPath(itemsPath);
          walk(node.body, [...frames, { alias: node.alias, basePath: itemsPath ?? [] }]);
          walk(node.elseBody, frames);
          break;
        }
        case 'if': {
          addPath(staticResolve(node.cond.path, frames));
          if (node.cond.comparand !== null && node.cond.comparand.kind === 'path') {
            addPath(staticResolve(node.cond.comparand.path, frames));
          }
          walk(node.thenBody, frames);
          walk(node.elseBody, frames);
          break;
        }
        case 'partial': {
          if (visiting.has(node.name)) break; // recursive partial walked once
          const body = getPartial(node.name);
          if (body === null) break;
          visiting.add(node.name);
          const partialParsed = parseCached(body);
          if (partialParsed.ok) walk(partialParsed.value, frames);
          visiting.delete(node.name);
          break;
        }
      }
    }
  };

  walk(parsed.value, []);
  return ok([...referenced].sort());
}
