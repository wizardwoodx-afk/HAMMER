/**
 * triggers/cron.ts — Five-field cron expressions on the swarm clock.
 *
 * Cron rules in capability 3 fire when the current clock minute matches
 * their expression. This module implements the classic Vixie-style subset:
 *
 *   minute (0-59)  hour (0-23)  dom (1-31)  month (1-12)  dow (0-7, 7≡0)
 *
 * Field forms: `*`, star/step (`star / n`), `a`, `a-b`, `a-b/n`, `a/n` and
 * comma-separated lists of those. Month and day-of-week accept three-letter
 * English names (`jan`…`dec`, `sun`…`sat`, case-insensitive). `7` is
 * normalized to Sunday. Every value is range-validated with a STRUCTURED
 * error naming the offending field and position.
 *
 * The classic dom/dow OR quirk is honored: when BOTH fields are restricted
 * (anything other than `*`), a day matches when EITHER field matches; when
 * only one is restricted, that one must match.
 *
 * All computation is UTC and driven purely by the injected swarm clock —
 * `cronMatches(parsed, clock.cronFields())` decides the present minute,
 * {@link nextCronFire} searches forward minute-by-minute (bounded to 366
 * days, returning null for unsatisfiable expressions such as
 * `0 0 31 2 *`), and {@link registerCronTimer} installs the recurring
 * `cron.tick` timer that containers wire to `TriggerService.onClockTick`.
 */

import type { ClockTimer, SimSwarmClock } from '../core';
import { shortHash } from '../core';

/** -----------------------------------------------------------------------
 * Field metadata
 * --------------------------------------------------------------------- */

/** The five cron fields, in expression order. */
export type CronFieldName = 'minute' | 'hour' | 'dom' | 'month' | 'dow';

/** The clock's current cron context (mirrors `SwarmClock.cronFields()`). */
export interface CronClockFields {
  readonly minute: number;
  readonly hour: number;
  readonly dom: number;
  readonly month: number;
  readonly dow: number;
}

/** Lowercase month names, index = month number - 1. */
const MONTH_NAMES: readonly string[] = [
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
];

/** Lowercase weekday names, index = dow number (0 = Sunday). */
const DOW_NAMES: readonly string[] = [
  'sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat',
];

/** Field order + ranges + name tables used by the parser. */
interface FieldMeta {
  readonly name: CronFieldName;
  readonly min: number;
  readonly max: number;
  readonly names: readonly string[] | null;
}

/** Metadata for the five fields, in expression order. */
const FIELD_META: readonly FieldMeta[] = [
  { name: 'minute', min: 0, max: 59, names: null },
  { name: 'hour', min: 0, max: 23, names: null },
  { name: 'dom', min: 1, max: 31, names: null },
  { name: 'month', min: 1, max: 12, names: MONTH_NAMES },
  { name: 'dow', min: 0, max: 7, names: DOW_NAMES },
];

/** -----------------------------------------------------------------------
 * Parse results
 * --------------------------------------------------------------------- */

/** A structured cron problem: message + which field + source position. */
export interface CronParseError {
  readonly message: string;
  readonly field: CronFieldName | null;
  readonly pos: number;
}

/** A parsed (validated) cron expression with its concrete value sets. */
export interface ParsedCron {
  /** The original expression text. */
  readonly expression: string;
  /** Sorted, de-duplicated minute values (0-59). */
  readonly minute: readonly number[];
  /** Sorted, de-duplicated hour values (0-23). */
  readonly hour: readonly number[];
  /** Sorted, de-duplicated day-of-month values (1-31). */
  readonly dom: readonly number[];
  /** Sorted, de-duplicated month values (1-12). */
  readonly month: readonly number[];
  /** Sorted, de-duplicated day-of-week values (0-6, 7 normalized to 0). */
  readonly dow: readonly number[];
  /** True when the dom field was anything other than `*`. */
  readonly domRestricted: boolean;
  /** True when the dow field was anything other than `*`. */
  readonly dowRestricted: boolean;
  /** Structured problems (empty when `ok`). */
  readonly errors: readonly CronParseError[];
  /** True when the expression parsed cleanly. */
  readonly ok: boolean;
}

/** -----------------------------------------------------------------------
 * Field parsing
 * --------------------------------------------------------------------- */

/** Resolve one value token (number or name) for a field, or null. */
function resolveValue(meta: FieldMeta, token: string): number | null {
  if (meta.names !== null) {
    const index = meta.names.indexOf(token.toLowerCase());
    if (index >= 0) return meta.name === 'month' ? index + 1 : index;
  }
  if (!/^\d+$/.test(token)) return null;
  return Number(token);
}

/** Normalize a dow value: 7 ≡ 0 (Sunday). */
function normalizeDow(meta: FieldMeta, value: number): number {
  return meta.name === 'dow' && value === 7 ? 0 : value;
}

/**
 * Parse a single field (`a`, `a-b`, `*`, with optional `/step`) and add
 * its values to `out`. Returns an error message or null.
 */
function parseFieldItem(
  meta: FieldMeta,
  item: string,
  out: Set<number>,
): string | null {
  const parts = item.split('/');
  if (parts.length > 2) return `too many '/' separators in '${item}'`;
  const rangePart = parts[0] ?? '';
  const stepPart = parts.length === 2 ? (parts[1] ?? '') : null;

  let start = meta.min;
  let end = meta.max;
  if (rangePart !== '*') {
    const bounds = rangePart.split('-');
    if (bounds.length > 2) return `too many '-' separators in '${item}'`;
    const rawStart = resolveValue(meta, bounds[0] ?? '');
    if (rawStart === null) return `invalid value '${bounds[0] ?? ''}' in ${meta.name} field`;
    if (bounds.length === 2) {
      const rawEnd = resolveValue(meta, bounds[1] ?? '');
      if (rawEnd === null) return `invalid value '${bounds[1] ?? ''}' in ${meta.name} field`;
      start = rawStart;
      end = rawEnd;
      if (start > end) return `inverted range '${rangePart}' in ${meta.name} field`;
    } else {
      start = rawStart;
      end = stepPart === null ? rawStart : meta.max;
    }
  }
  if (start < meta.min || start > meta.max) {
    return `${meta.name} value ${start} out of range ${meta.min}..${meta.max}`;
  }
  if (end < meta.min || end > meta.max) {
    return `${meta.name} value ${end} out of range ${meta.min}..${meta.max}`;
  }
  let step = 1;
  if (stepPart !== null) {
    if (!/^\d+$/.test(stepPart) || Number(stepPart) < 1) {
      return `step must be a positive integer, got '${stepPart}'`;
    }
    step = Number(stepPart);
  }
  for (let value = start; value <= end; value += step) {
    out.add(normalizeDow(meta, value));
  }
  return null;
}

/** Parse one whole field (comma-separated items) into a sorted set. */
function parseField(
  meta: FieldMeta,
  text: string,
  fieldPos: number,
  errors: CronParseError[],
): { values: readonly number[]; restricted: boolean } {
  const out = new Set<number>();
  let restricted = false;
  let offset = 0;
  for (const item of text.split(',')) {
    if (item.length === 0) {
      errors.push({
        message: `empty item in ${meta.name} field`,
        field: meta.name,
        pos: fieldPos + offset,
      });
      offset += 1;
      continue;
    }
    if (item !== '*' ) restricted = true;
    const problem = parseFieldItem(meta, item, out);
    if (problem !== null) {
      errors.push({ message: problem, field: meta.name, pos: fieldPos + offset });
    }
    offset += item.length + 1;
  }
  const values = [...out].sort((a, b) => a - b);
  return { values, restricted };
}

/** Split the expression into the five fields, tracking source positions. */
function splitFields(expression: string): { texts: string[]; positions: number[] } | null {
  const texts: string[] = [];
  const positions: number[] = [];
  let index = 0;
  while (index < expression.length) {
    while (index < expression.length && /\s/.test(expression[index] as string)) index += 1;
    if (index >= expression.length) break;
    const start = index;
    while (index < expression.length && !/\s/.test(expression[index] as string)) index += 1;
    texts.push(expression.slice(start, index));
    positions.push(start);
  }
  if (texts.length !== 5) return null;
  return { texts, positions };
}

/** -----------------------------------------------------------------------
 * Public parsing API (cached)
 * --------------------------------------------------------------------- */

const CRON_CACHE_CAPACITY = 256;
const cronCache = new Map<string, ParsedCron>();

/**
 * Parse a five-field cron expression. Results are cached by source text
 * (bounded); the same string always yields the same frozen object.
 */
export function parseCron(expression: string): ParsedCron {
  const hit = cronCache.get(expression);
  if (hit !== undefined) return hit;
  const parsed = parseCronUncached(expression);
  cronCache.set(expression, parsed);
  if (cronCache.size > CRON_CACHE_CAPACITY) {
    const oldest = cronCache.keys().next().value;
    if (oldest !== undefined) cronCache.delete(oldest);
  }
  return parsed;
}

/** Uncached parse used by {@link parseCron}. */
function parseCronUncached(expression: string): ParsedCron {
  const errors: CronParseError[] = [];
  const split = splitFields(expression);
  if (split === null) {
    errors.push({
      message: `expected 5 cron fields (minute hour dom month dow), got ${splitFieldsCount(expression)}`,
      field: null,
      pos: 0,
    });
    return frozenCron(expression, [], [], [], [], [], false, false, errors);
  }
  const results = FIELD_META.map((meta, i) => {
    const text = split.texts[i] ?? '';
    const pos = split.positions[i] ?? 0;
    const result = parseField(meta, text, pos, errors);
    return result;
  });
  const parsed = frozenCron(
    expression,
    results[0]?.values ?? [],
    results[1]?.values ?? [],
    results[2]?.values ?? [],
    results[3]?.values ?? [],
    results[4]?.values ?? [],
    results[2]?.restricted ?? false,
    results[4]?.restricted ?? false,
    errors,
  );
  return parsed;
}

/** Count fields without building arrays twice (used in the error message). */
function splitFieldsCount(expression: string): number {
  let count = 0;
  let inField = false;
  for (let i = 0; i < expression.length; i += 1) {
    const isSpace = /\s/.test(expression[i] as string);
    if (!isSpace && !inField) {
      count += 1;
      inField = true;
    } else if (isSpace) {
      inField = false;
    }
  }
  return count;
}

/** Assemble + freeze a ParsedCron. */
function frozenCron(
  expression: string,
  minute: readonly number[],
  hour: readonly number[],
  dom: readonly number[],
  month: readonly number[],
  dow: readonly number[],
  domRestricted: boolean,
  dowRestricted: boolean,
  errors: CronParseError[],
): ParsedCron {
  return Object.freeze({
    expression,
    minute: Object.freeze(minute),
    hour: Object.freeze(hour),
    dom: Object.freeze(dom),
    month: Object.freeze(month),
    dow: Object.freeze(dow),
    domRestricted,
    dowRestricted,
    errors: Object.freeze(errors),
    ok: errors.length === 0,
  });
}

/** Clear the cron parse cache (tests + restores only). */
export function resetCronCache(): void {
  cronCache.clear();
}

/** -----------------------------------------------------------------------
 * Matching
 * --------------------------------------------------------------------- */

/** Internal set view of a parsed expression (cached for fast matching). */
interface CronSets {
  readonly minute: ReadonlySet<number>;
  readonly hour: ReadonlySet<number>;
  readonly dom: ReadonlySet<number>;
  readonly month: ReadonlySet<number>;
  readonly dow: ReadonlySet<number>;
  readonly domRestricted: boolean;
  readonly dowRestricted: boolean;
}

const cronSetsCache = new Map<string, CronSets>();

/** Build (and cache) the set view used by the matchers. */
function cronSets(parsed: ParsedCron): CronSets {
  const hit = cronSetsCache.get(parsed.expression);
  if (hit !== undefined) return hit;
  const sets: CronSets = Object.freeze({
    minute: new Set(parsed.minute),
    hour: new Set(parsed.hour),
    dom: new Set(parsed.dom),
    month: new Set(parsed.month),
    dow: new Set(parsed.dow),
    domRestricted: parsed.domRestricted,
    dowRestricted: parsed.dowRestricted,
  });
  cronSetsCache.set(parsed.expression, sets);
  if (cronSetsCache.size > CRON_CACHE_CAPACITY) {
    const oldest = cronSetsCache.keys().next().value;
    if (oldest !== undefined) cronSetsCache.delete(oldest);
  }
  return sets;
}

/**
 * Does the expression match the given clock fields? Honors the dom/dow OR
 * semantics: both restricted → either matches; one restricted → that one
 * must match; neither → every day qualifies.
 */
export function cronMatches(parsed: ParsedCron, fields: CronClockFields): boolean {
  const sets = cronSets(parsed);
  if (!sets.minute.has(fields.minute) || !sets.hour.has(fields.hour) || !sets.month.has(fields.month)) {
    return false;
  }
  const domOk = sets.dom.has(fields.dom);
  const dowOk = sets.dow.has(fields.dow);
  if (sets.domRestricted && sets.dowRestricted) return domOk || dowOk;
  if (sets.domRestricted) return domOk;
  if (sets.dowRestricted) return dowOk;
  return true;
}

/** -----------------------------------------------------------------------
 * Next-fire search (bounded to 366 days)
 * --------------------------------------------------------------------- */

/** Result of a successful forward search. */
export interface NextCronFire {
  /** Absolute UTC epoch-milliseconds of the next matching minute. */
  readonly atMs: number;
  /** The cron fields at that minute. */
  readonly fields: CronClockFields;
}

/** The next whole minute boundary strictly after `fromMs`. */
export function nextMinuteBoundaryMs(fromMs: number): number {
  return Math.floor(fromMs / 60_000) * 60_000 + 60_000;
}

/** Build the cron field tuple for one UTC epoch-millisecond instant. */
function fieldsOfMs(ms: number): CronClockFields {
  const date = new Date(ms);
  return {
    minute: date.getUTCMinutes(),
    hour: date.getUTCHours(),
    dom: date.getUTCDate(),
    month: date.getUTCMonth() + 1,
    dow: date.getUTCDay(),
  };
}

/** The search bound: 366 days of minutes (covers a full leap year). */
const SEARCH_LIMIT_MINUTES = 366 * 24 * 60;

/**
 * Search forward minute-by-minute for the next matching minute. The search
 * is bounded to 366 days; expressions that can never match (for example
 * `0 0 31 2 *` — February 31st) return null.
 */
export function nextCronFire(parsed: ParsedCron, fromMs: number): NextCronFire | null {
  if (!parsed.ok) return null;
  const sets = cronSets(parsed);
  // Fast bail on structurally empty fields (defensive; parser guarantees
  // non-empty sets for ok expressions).
  if (parsed.minute.length === 0 || parsed.hour.length === 0 || parsed.month.length === 0) {
    return null;
  }
  const startMs = nextMinuteBoundaryMs(fromMs);
  for (let i = 0; i < SEARCH_LIMIT_MINUTES; i += 1) {
    const ms = startMs + i * 60_000;
    const fields = fieldsOfMs(ms);
    if (cronMatches(parsed, fields)) {
      return { atMs: ms, fields };
    }
  }
  return null;
}

/** Convenience: next fire from the clock's current time. */
export function nextCronFireFromClock(parsed: ParsedCron, clock: SimSwarmClock): NextCronFire | null {
  return nextCronFire(parsed, clock.rawMs());
}

/**
 * Read the cron context off ANY SwarmClock: uses the concrete
 * `cronFields()` when the clock exposes it (SimSwarmClock does) and
 * otherwise derives the identical UTC field tuple from `rawMs()` — the
 * two are interchangeable by construction.
 */
export function cronFieldsOfClock(clock: { rawMs(): number; cronFields?: () => CronClockFields }): CronClockFields {
  if (typeof clock.cronFields === 'function') return clock.cronFields();
  return fieldsOfMs(clock.rawMs());
}

/** -----------------------------------------------------------------------
 * Human description
 * --------------------------------------------------------------------- */

/** Join a list of numbers/words for prose ("1, 3 and 5"). */
function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;
}

/** Describe one field's value list in prose. */
function describeValues(
  values: readonly number[],
  allValue: string,
  word: string,
  nameOf?: (value: number) => string,
): string {
  if (values.length === 0) return allValue;
  const rendered = values.map((value) => (nameOf !== undefined ? nameOf(value) : String(value)));
  const head = `${word}${values.length > 1 ? 's' : ''}`;
  return `${head} ${joinList(rendered)}`;
}

/**
 * Render a deterministic human description of the schedule, for the
 * dashboard and rule editors. Covers the common shapes with natural text
 * and falls back to a precise enumeration.
 */
export function describeCron(parsed: ParsedCron): string {
  if (!parsed.ok) {
    return `invalid expression '${parsed.expression}'`;
  }
  const everyMinute = parsed.minute.length === 60;
  const everyHour = parsed.hour.length === 24;
  const everyMonth = parsed.month.length === 12;
  const minutes = describeValues(parsed.minute, 'every minute', 'at minute');
  const hours = everyHour ? 'past every hour' : describeValues(parsed.hour, 'past every hour', 'past hour');
  const dayPart = parsed.domRestricted && parsed.dowRestricted
    ? ` on ${joinList(parsed.dom.map(String))} or ${joinList(parsed.dow.map((value) => DOW_NAMES[value] ?? '?'))}`
    : (parsed.domRestricted
      ? ` on ${describeValues(parsed.dom, 'every day', 'day-of-month')}`
      : '')
      + (parsed.dowRestricted
        ? ` on ${joinList(parsed.dow.map((value) => DOW_NAMES[value] ?? '?'))}`
        : '');
  if (everyMinute && everyHour && everyMonth && !parsed.domRestricted && !parsed.dowRestricted) {
    return 'every minute';
  }
  const monthNames = parsed.month.map((value) => MONTH_NAMES[value - 1] ?? '?');
  const monthPart = everyMonth ? '' : ` in ${joinList(monthNames)}`;
  return `${minutes} ${hours}${dayPart}${monthPart}`.replace(/\s+/g, ' ').trim();
}

/** -----------------------------------------------------------------------
 * Timer registration
 * --------------------------------------------------------------------- */

/** Options for {@link registerCronTimer}. */
export interface CronTimerOptions {
  /** Stable timer id (defaults to a hash of the owner). */
  readonly timerId?: string;
  /** Owning component name, for dashboards. */
  readonly owner?: string;
  /** Tick interval; defaults to one simulated minute. */
  readonly intervalMs?: number;
  /** Tenant the emitted events belong to. */
  readonly tenantId?: string;
}

/**
 * Register the recurring `cron.tick` timer on a simulation clock. The
 * timer fires at the next whole minute boundary and re-arms every
 * `intervalMs` (default 60 000). Container wiring then forwards the fired
 * events to `TriggerService.onClockTick`.
 */
export function registerCronTimer(clock: SimSwarmClock, options?: CronTimerOptions): ClockTimer {
  const owner = options?.owner ?? 'triggers';
  const intervalMs = options?.intervalMs ?? 60_000;
  const timer: ClockTimer = {
    timerId: options?.timerId ?? `cron-tick-${shortHash(owner)}`,
    owner,
    fireAtMs: nextMinuteBoundaryMs(clock.rawMs()),
    intervalMs,
    eventName: 'cron.tick',
    payload: () => ({ ...clock.cronFields(), firedAt: clock.now(), owner }),
    tenantId: options?.tenantId ?? 'default',
    enabled: true,
  };
  clock.setTimer(timer);
  return timer;
}
