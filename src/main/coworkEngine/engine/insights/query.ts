// A small, hand-written query language over recorded activity facts.
//
// Source text is tokenized with exact positions, parsed by a Pratt parser
// into a typed AST, then evaluated in memory. No SQL, no dynamic evaluation,
// and no string-building into a database: the facts are already materialized
// and the parser never sees anything but the caller's query string.

import {
  METRIC_TABLE,
  UNGROUPED_KEY,
  bucketStartOf,
  dayKeyUtc,
  hourKeyUtc,
  microsToUsd,
  normalizeRange,
  type ActivityFact,
  type BucketSize,
  type InsightsConfig,
  type JsonValue,
  type Millis,
  type SeriesMetric,
} from './types';

/* ------------------------------------------------------------------------- */
/* Vocabulary                                                                */
/* ------------------------------------------------------------------------- */

export type DslMetric = SeriesMetric | 'calls' | 'events';

export const QUERY_METRICS: readonly DslMetric[] = Object.freeze([
  ...Object.keys(METRIC_TABLE),
  'calls',
  'events',
] as DslMetric[]);

export const QUERY_DIMENSIONS = Object.freeze([
  'actor',
  'model',
  'objective',
  'tool',
  'kind',
  'day',
  'hour',
] as const);
export type DslDimension = (typeof QUERY_DIMENSIONS)[number];

export const QUERY_FIELDS = Object.freeze([
  'actor',
  'model',
  'objective',
  'tool',
  'kind',
  'cost',
  'tokens',
  'ts',
] as const);
export type DslField = (typeof QUERY_FIELDS)[number];

export const QUERY_BUCKETS = Object.freeze(['hour', 'day', 'week'] as const);
export type DslCmpOp = '==' | '!=' | '>=' | '<=' | '>' | '<';
export const QUERY_CMP_OPS = Object.freeze(['==', '!=', '>=', '<=', '>', '<'] as const);
export type DslValue = string | number;

export const DSL_KEYWORDS = Object.freeze([
  'select',
  'by',
  'where',
  'and',
  'or',
  'not',
  'in',
  'bucket',
  'limit',
] as const);

/* ------------------------------------------------------------------------- */
/* AST and diagnostics                                                       */
/* ------------------------------------------------------------------------- */

export type DslExpr =
  | { readonly kind: 'cmp'; readonly field: DslField; readonly op: DslCmpOp; readonly value: DslValue }
  | { readonly kind: 'in'; readonly field: DslField; readonly values: readonly DslValue[] }
  | { readonly kind: 'and'; readonly left: DslExpr; readonly right: DslExpr }
  | { readonly kind: 'or'; readonly left: DslExpr; readonly right: DslExpr }
  | { readonly kind: 'not'; readonly inner: DslExpr };

export interface DslQuery {
  readonly metrics: readonly DslMetric[];
  readonly dimensions: readonly DslDimension[];
  readonly filter: DslExpr | null;
  readonly bucket: BucketSize | null;
  /** 0 means the engine default should be used. */
  readonly limit: number;
}

export interface ParseDiagnostic {
  readonly message: string;
  readonly index: number;
  readonly length: number;
  readonly line: number;
  readonly column: number;
}

export class QueryParseError extends Error {
  readonly diagnostics: readonly ParseDiagnostic[];

  constructor(diagnostics: readonly ParseDiagnostic[]) {
    const first = diagnostics[0];
    super(
      first === undefined
        ? 'query parse error'
        : `query parse error at line ${first.line}, column ${first.column} (index ${first.index}): ${first.message}`,
    );
    this.name = 'QueryParseError';
    this.diagnostics = diagnostics;
  }
}

function lineColumnOf(source: string, index: number): { line: number; column: number } {
  const upTo = source.slice(0, Math.max(0, Math.min(index, source.length)));
  const lines = upTo.split('\n');
  return { line: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

/* ------------------------------------------------------------------------- */
/* Tokenizer                                                                 */
/* ------------------------------------------------------------------------- */

export type TokenKind = 'keyword' | 'ident' | 'number' | 'string' | 'op' | 'punct' | 'eof';

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly value?: string;
  readonly number?: number;
  readonly index: number;
  readonly length: number;
}

const KEYWORD_SET: ReadonlySet<string> = new Set<string>(DSL_KEYWORDS);

/** Tokenize with byte-exact positions; malformed input throws immediately. */
export function tokenizeQuery(source: string): readonly Token[] {
  const tokens: Token[] = [];
  const fail = (message: string, index: number, length: number): never => {
    const { line, column } = lineColumnOf(source, index);
    throw new QueryParseError([{ message, index, length: Math.max(1, length), line, column }]);
  };
  let i = 0;
  const isIdentStart = (c: string): boolean => /[A-Za-z_]/.test(c);
  const isIdentPart = (c: string): boolean => /[A-Za-z0-9_]/.test(c);
  const isDigit = (c: string): boolean => c >= '0' && c <= '9';

  while (i < source.length) {
    const c = source[i] as string;
    if (' \t\n\r\f\v'.includes(c)) {
      i += 1;
      continue;
    }
    if (isIdentStart(c)) {
      const start = i;
      while (i < source.length && isIdentPart(source[i] as string)) i += 1;
      const text = source.slice(start, i);
      const lower = text.toLowerCase();
      tokens.push(
        KEYWORD_SET.has(lower)
          ? { kind: 'keyword', text: lower, index: start, length: i - start }
          : { kind: 'ident', text, index: start, length: i - start },
      );
      continue;
    }
    if (isDigit(c) || (c === '-' && isDigit(source[i + 1] ?? ''))) {
      const start = i;
      if (c === '-') i += 1;
      while (i < source.length && isDigit(source[i] as string)) i += 1;
      if (i < source.length && source[i] === '.') {
        i += 1;
        if (i >= source.length || !isDigit(source[i] as string)) {
          fail('number has a trailing decimal point', start, i - start);
        }
        while (i < source.length && isDigit(source[i] as string)) i += 1;
      }
      const text = source.slice(start, i);
      const value = Number(text);
      if (!Number.isFinite(value)) fail(`"${text}" is not a finite number`, start, i - start);
      tokens.push({ kind: 'number', text, number: value, index: start, length: i - start });
      continue;
    }
    if (c === "'" || c === '"') {
      const start = i;
      const quote = c;
      i += 1;
      let out = '';
      let closed = false;
      while (i < source.length) {
        const ch = source[i] as string;
        if (ch === '\\') {
          const escape = i + 1 < source.length ? source[i + 1] : undefined;
          if (escape === '\\') out += '\\';
          else if (escape === "'") out += "'";
          else if (escape === '"') out += '"';
          else if (escape === 'n') out += '\n';
          else if (escape === 't') out += '\t';
          else if (escape === 'r') out += '\r';
          else out += escape ?? '';
          i += 2;
          continue;
        }
        if (ch === quote) {
          i += 1;
          closed = true;
          break;
        }
        out += ch;
        i += 1;
      }
      if (!closed) fail('unterminated string literal', start, i - start);
      tokens.push({
        kind: 'string',
        text: source.slice(start, i),
        value: out,
        index: start,
        length: i - start,
      });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '>=' || two === '<=') {
      tokens.push({ kind: 'op', text: two, index: i, length: 2 });
      i += 2;
      continue;
    }
    if (c === '>' || c === '<') {
      tokens.push({ kind: 'op', text: c, index: i, length: 1 });
      i += 1;
      continue;
    }
    if (c === '(' || c === ')' || c === ',') {
      tokens.push({ kind: 'punct', text: c, index: i, length: 1 });
      i += 1;
      continue;
    }
    fail(`unexpected character "${c}"`, i, 1);
  }
  tokens.push({ kind: 'eof', text: '', index: source.length, length: 1 });
  return tokens;
}

/* ------------------------------------------------------------------------- */
/* Pratt parser                                                              */
/* ------------------------------------------------------------------------- */

const BP_OR = 1;
const BP_AND = 2;
const BP_NOT = 3;

function describe(token: Token): string {
  switch (token.kind) {
    case 'eof':
      return 'end of query';
    case 'string':
      return `string "${token.value ?? ''}"`;
    case 'number':
      return `number ${token.text}`;
    default:
      return `"${token.text}"`;
  }
}

class QueryParser {
  private pos = 0;

  constructor(
    private readonly tokens: readonly Token[],
    private readonly sourceText: string,
  ) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)] as Token;
  }

  private advance(): Token {
    const token = this.tokens[this.pos] as Token;
    if (token.kind !== 'eof') this.pos += 1;
    return token;
  }

  private fail(message: string, token: Token): never {
    const { line, column } = lineColumnOf(this.sourceText, token.index);
    throw new QueryParseError([
      { message, index: token.index, length: Math.max(1, token.length), line, column },
    ]);
  }

  private expectKeyword(keyword: string, why: string): Token {
    const token = this.peek();
    if (token.kind === 'keyword' && token.text === keyword) return this.advance();
    this.fail(`expected "${keyword}" ${why}, found ${describe(token)}`, token);
  }

  private expectPunct(ch: string, why: string): Token {
    const token = this.peek();
    if (token.kind === 'punct' && token.text === ch) return this.advance();
    this.fail(`expected "${ch}" ${why}, found ${describe(token)}`, token);
  }

  parseQuery(): DslQuery {
    this.expectKeyword('select', 'to start a query');
    const metrics = this.parseNameList('metric', QUERY_METRICS, 'select');
    const dimensions =
      this.peek().kind === 'keyword' && this.peek().text === 'by'
        ? this.parseByClause()
        : [];
    const filter =
      this.peek().kind === 'keyword' && this.peek().text === 'where'
        ? this.parseWhereClause()
        : null;
    const bucket =
      this.peek().kind === 'keyword' && this.peek().text === 'bucket'
        ? this.parseBucketClause()
        : null;
    const limit =
      this.peek().kind === 'keyword' && this.peek().text === 'limit'
        ? this.parseLimitClause()
        : 0;
    const end = this.peek();
    if (end.kind !== 'eof') {
      this.fail(`unexpected trailing ${describe(end)} after the query`, end);
    }
    return { metrics, dimensions, filter, bucket, limit };
  }

  private parseNameList<T extends string>(
    label: string,
    allowed: readonly T[],
    after: string,
  ): T[] {
    const out: T[] = [];
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'ident') {
        this.fail(`expected a ${label} name after "${after}", found ${describe(token)}`, token);
      }
      this.advance();
      if (!allowed.includes(token.text as T)) {
        this.fail(
          `"${token.text}" is not a ${label} (expected one of: ${allowed.join(', ')})`,
          token,
        );
      }
      if (!out.includes(token.text as T)) out.push(token.text as T);
      if (this.peek().kind === 'punct' && this.peek().text === ',') {
        this.advance();
        continue;
      }
      break;
    }
    return out;
  }

  private parseByClause(): DslDimension[] {
    this.advance();
    return this.parseNameList('dimension', QUERY_DIMENSIONS, 'by');
  }

  private parseWhereClause(): DslExpr {
    this.advance();
    return this.parseExpr(BP_OR);
  }

  private parseBucketClause(): BucketSize {
    this.advance();
    return this.parseNameList('bucket size', QUERY_BUCKETS, 'bucket')[0] as BucketSize;
  }

  private parseLimitClause(): number {
    this.advance();
    const token = this.peek();
    if (token.kind !== 'number' || token.number === undefined) {
      this.fail(`expected a number after "limit", found ${describe(token)}`, token);
    }
    this.advance();
    const value = Math.floor(token.number);
    if (value < 1) this.fail('limit must be >= 1', token);
    return value;
  }

  private parseExpr(minBp: number): DslExpr {
    let left = this.parseNud();
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'keyword') break;
      if (token.text === 'and') {
        if (BP_AND < minBp) break;
        this.advance();
        left = { kind: 'and', left, right: this.parseExpr(BP_AND + 1) };
        continue;
      }
      if (token.text === 'or') {
        if (BP_OR < minBp) break;
        this.advance();
        left = { kind: 'or', left, right: this.parseExpr(BP_OR + 1) };
        continue;
      }
      break;
    }
    return left;
  }

  private parseNud(): DslExpr {
    const token = this.peek();
    if (token.kind === 'keyword' && token.text === 'not') {
      this.advance();
      return { kind: 'not', inner: this.parseExpr(BP_NOT) };
    }
    if (token.kind === 'punct' && token.text === '(') {
      this.advance();
      const inner = this.parseExpr(BP_OR);
      this.expectPunct(')', 'to close the parenthesized condition');
      return inner;
    }
    return this.parseComparison();
  }

  private dslValueOf(token: Token): DslValue {
    if (token.kind === 'string') return token.value ?? '';
    if (token.kind === 'number' && token.number !== undefined) return token.number;
    return token.text;
  }

  private parseComparison(): DslExpr {
    const token = this.peek();
    if (token.kind !== 'ident') {
      this.fail(
        `expected a field name (one of: ${QUERY_FIELDS.join(', ')}) to start a condition, found ${describe(token)}`,
        token,
      );
    }
    this.advance();
    const field = token.text;
    if (!QUERY_FIELDS.includes(field as DslField)) {
      this.fail(`"${field}" is not a filterable field (expected one of: ${QUERY_FIELDS.join(', ')})`, token);
    }
    const opToken = this.peek();
    if (opToken.kind === 'keyword' && opToken.text === 'in') {
      this.advance();
      this.expectPunct('(', 'to open the "in" value list');
      const values: DslValue[] = [];
      for (;;) {
        const valueToken = this.peek();
        if (valueToken.kind === 'string' || valueToken.kind === 'number') {
          values.push(this.dslValueOf(valueToken));
          this.advance();
        } else {
          this.fail(`expected a string or number in the "in" list, found ${describe(valueToken)}`, valueToken);
        }
        if (this.peek().kind === 'punct' && this.peek().text === ',') {
          this.advance();
          continue;
        }
        break;
      }
      this.expectPunct(')', 'to close the "in" value list');
      return { kind: 'in', field: field as DslField, values };
    }
    if (opToken.kind !== 'op' || !QUERY_CMP_OPS.includes(opToken.text as DslCmpOp)) {
      this.fail(
        `expected a comparison operator (==, !=, >=, <=, >, <) or "in" after "${field}", found ${describe(opToken)}`,
        opToken,
      );
    }
    this.advance();
    const valueToken = this.peek();
    if (valueToken.kind !== 'string' && valueToken.kind !== 'number') {
      this.fail(`expected a string or number value, found ${describe(valueToken)}`, valueToken);
    }
    this.advance();
    return {
      kind: 'cmp',
      field: field as DslField,
      op: opToken.text as DslCmpOp,
      value: this.dslValueOf(valueToken),
    };
  }
}

/** Parse a query, throwing `QueryParseError` with exact positions. */
export function parseQuery(source: string): DslQuery {
  return new QueryParser(tokenizeQuery(source), source).parseQuery();
}

/** Parse without throwing; errors carry the full diagnostic list. */
export function tryParseQuery(
  source: string,
): { readonly ok: true; readonly query: DslQuery } | { readonly ok: false; readonly diagnostics: readonly ParseDiagnostic[] } {
  try {
    return { ok: true, query: parseQuery(source) };
  } catch (error) {
    if (error instanceof QueryParseError) return { ok: false, diagnostics: error.diagnostics };
    throw error;
  }
}

/* ------------------------------------------------------------------------- */
/* Evaluation                                                                */
/* ------------------------------------------------------------------------- */

export function fieldValueOf(fact: ActivityFact, field: DslField): string | number {
  switch (field) {
    case 'actor':
      return fact.actorId ?? UNGROUPED_KEY;
    case 'model':
      return fact.model ?? UNGROUPED_KEY;
    case 'objective':
      return fact.objectiveId ?? UNGROUPED_KEY;
    case 'tool':
      return fact.tool ?? UNGROUPED_KEY;
    case 'kind':
      return fact.kind;
    case 'cost':
      return microsToUsd(fact.costUsdMicros);
    case 'tokens':
      return fact.inputTokens + fact.outputTokens;
    case 'ts':
      return fact.ts;
  }
}

/** Ordered comparison; mixed types compare unequal and never order. */
export function compareValues(a: string | number, op: DslCmpOp, b: DslValue): boolean {
  const bothNumbers = typeof a === 'number' && typeof b === 'number';
  const bothStrings = typeof a === 'string' && typeof b === 'string';
  if (!bothNumbers && !bothStrings) {
    if (op === '==') return false;
    if (op === '!=') return true;
    return false;
  }
  switch (op) {
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    case '>=':
      return a >= (b as string | number);
    case '<=':
      return a <= (b as string | number);
    case '>':
      return a > (b as string | number);
    case '<':
      return a < (b as string | number);
  }
}

export function evalCondition(expr: DslExpr, fact: ActivityFact): boolean {
  switch (expr.kind) {
    case 'cmp':
      return compareValues(fieldValueOf(fact, expr.field), expr.op, expr.value);
    case 'in': {
      const value = fieldValueOf(fact, expr.field);
      return expr.values.some((candidate) => candidate === value);
    }
    case 'and':
      return evalCondition(expr.left, fact) && evalCondition(expr.right, fact);
    case 'or':
      return evalCondition(expr.left, fact) || evalCondition(expr.right, fact);
    case 'not':
      return !evalCondition(expr.inner, fact);
  }
}

/** Aggregate one metric over the facts of one group. */
export function aggregateMetric(metric: DslMetric, facts: readonly ActivityFact[]): number {
  if (metric === 'events') return facts.length;
  if (metric === 'calls') return facts.filter((fact) => fact.kind === 'model').length;
  const meta = METRIC_TABLE[metric];
  let sum = 0;
  for (const fact of facts) {
    if (!meta.kinds.includes(fact.kind)) continue;
    if (meta.aggregate === 'sum_tokens') sum += fact.inputTokens + fact.outputTokens;
    else if (meta.aggregate === 'sum_cost') sum += fact.costUsdMicros;
    else sum += 1;
  }
  return meta.aggregate === 'sum_cost' ? roundUsd6(microsToUsd(sum)) : sum;
}

function roundUsd6(usd: number): number {
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export function dimensionValueOf(fact: ActivityFact, dimension: DslDimension): string {
  switch (dimension) {
    case 'actor':
      return fact.actorId ?? UNGROUPED_KEY;
    case 'model':
      return fact.model ?? UNGROUPED_KEY;
    case 'objective':
      return fact.objectiveId ?? UNGROUPED_KEY;
    case 'tool':
      return fact.tool ?? UNGROUPED_KEY;
    case 'kind':
      return fact.kind;
    case 'day':
      return dayKeyUtc(fact.ts);
    case 'hour':
      return hourKeyUtc(fact.ts);
  }
}

interface Group {
  readonly keys: readonly JsonValue[];
  readonly sortKeys: readonly string[];
  readonly facts: ActivityFact[];
  readonly bucketStart: Millis | null;
}

function compareSortKeys(a: readonly string[], b: readonly string[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const av = a[i] ?? '';
    const bv = b[i] ?? '';
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

export interface QueryResultSet {
  readonly columns: readonly string[];
  readonly rows: readonly JsonValue[][];
  readonly rowCount: number;
  readonly durationMs: number;
  readonly source: 'ledger';
}

/**
 * Parse and evaluate a query against a fact array. Parse errors propagate;
 * every other input degrades to an empty result set rather than throwing.
 */
export function evaluateQuery(
  dsl: string,
  facts: readonly ActivityFact[],
  config: Readonly<InsightsConfig>,
  range?: { readonly from: Millis; readonly to: Millis },
  now: Millis = Date.now(),
): QueryResultSet {
  const started = now;
  const query = parseQuery(dsl);
  const resolved = normalizeRange(range, now, config);
  const inRange = facts.filter((fact) => fact.ts >= resolved.from && fact.ts <= resolved.to);
  const filtered = query.filter === null ? inRange : inRange.filter((fact) => evalCondition(query.filter as DslExpr, fact));
  const limit = Math.max(
    1,
    Math.min(config.maxQueryLimit, query.limit > 0 ? query.limit : config.defaultQueryLimit),
  );

  const groups = new Map<string, Group>();
  for (const fact of filtered) {
    const values: JsonValue[] = query.dimensions.map((dimension) => dimensionValueOf(fact, dimension));
    const bucketStart = query.bucket === null ? null : bucketStartOf(fact.ts, query.bucket);
    if (bucketStart !== null) values.push(bucketStart);
    const key = JSON.stringify(values);
    const existing = groups.get(key);
    if (existing !== undefined) {
      existing.facts.push(fact);
      continue;
    }
    groups.set(key, {
      keys: values,
      sortKeys: values.map((value) => String(value)),
      facts: [fact],
      bucketStart,
    });
  }

  const columns: string[] = [
    ...query.dimensions,
    ...(query.bucket !== null ? ['t'] : []),
    ...query.metrics,
  ];
  const materialized: Array<{ cells: JsonValue[]; group: Group }> = [];
  for (const group of groups.values()) {
    const cells: JsonValue[] = [...group.keys];
    for (const metric of query.metrics) cells.push(aggregateMetric(metric, group.facts));
    materialized.push({ cells, group });
  }

  if (query.bucket !== null) {
    materialized.sort((a, b) => {
      const ta = a.group.bucketStart ?? 0;
      const tb = b.group.bucketStart ?? 0;
      return ta === tb ? compareSortKeys(a.group.sortKeys, b.group.sortKeys) : ta - tb;
    });
  } else {
    materialized.sort((a, b) => {
      const first = query.metrics[0];
      if (first !== undefined) {
        const columnIndex = query.dimensions.length;
        const av = a.cells[columnIndex];
        const bv = b.cells[columnIndex];
        const na = typeof av === 'number' ? av : 0;
        const nb = typeof bv === 'number' ? bv : 0;
        if (na !== nb) return nb - na;
      }
      return compareSortKeys(a.group.sortKeys, b.group.sortKeys);
    });
  }

  const rows: JsonValue[][] = materialized.slice(0, limit).map((row) => row.cells);
  return {
    columns,
    rows,
    rowCount: rows.length,
    durationMs: Math.max(0, now - started),
    source: 'ledger',
  };
}
