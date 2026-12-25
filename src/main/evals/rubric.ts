/**
 * SelfImpulse — evals: the rubric checkers and the weighted score.
 *
 * `applyRubric` is the heart of the harness: it takes a rubric (a list of
 * weighted criteria) and the observation of one run (output text, recorded
 * tool calls, engine turn count) and produces one verdict per criterion
 * plus the weighted score:
 *
 * ```text
 * score  = 100 · Σ(weightᵢ · passedᵢ) / Σ(weightᵢ)   (rounded to 2 decimals)
 * passed ⟺ every criterion passed
 * ```
 *
 * Every checker is total: it never throws on run-shaped input, and every
 * failure verdict carries a human-readable reason quoting the evidence
 * (match counts, resolved path values, measured bounds) so a failing
 * criterion explains itself.
 *
 * The per-kind contracts:
 *
 * - **keyword** — case-insensitive, non-overlapping occurrences of
 *   `keyword` in the output must reach `minCount` (default 1).
 * - **regex** — the pattern, anchored as `^(?:pattern)$`, must match the
 *   *whole* output. `g` and `m` flags are rejected at validation time (a
 *   global or multiline flag would silently break full-match semantics).
 * - **json_contains** — the output must parse as JSON (strict text, or one
 *   fenced code block) and the deep `path` must resolve; when `value` is
 *   present the resolved value must deep-equal it.
 * - **length_bounds** — the output's length, counted per `unit`
 *   (`chars` / `words` / `lines`), must lie within the inclusive bounds.
 * - **tool_used** — the recorded tool-call trace must contain `tool` at
 *   least `minTimes` times (1 by default; with `requireOk`, matching calls
 *   must also have succeeded).
 * - **no_tool_used** — zero tool calls were recorded; or, with `tool`,
 *   that specific tool was never called.
 * - **max_turns** — the recorded engine turn count must stay at or under
 *   `max`.
 */

import { SelfImpulseError } from '@shared/contracts'
import { jsonValueEquals, lookupJsonPath, parseJsonOutput } from './jsonPath'
import type {
  EvalRunResult,
  EvalToolCall,
  JsonContainsRubricItem,
  KeywordRubricItem,
  LengthBoundsRubricItem,
  LengthUnit,
  MaxTurnsRubricItem,
  NoToolUsedRubricItem,
  RegexRubricItem,
  RubricItem,
  RubricVerdict,
  ToolUsedRubricItem
} from './types'

// ---------------------------------------------------------------------------
// The observation the checkers see
// ---------------------------------------------------------------------------

/** The slice of a run the rubric is applied to. */
export interface RubricObservation {
  /** The coworker's final output text. */
  text: string
  /** Tool calls recorded during the run, in call order. */
  toolCalls: EvalToolCall[]
  /** Engine turns used (>= 1). */
  turns: number
}

/** Score precision: two decimals keep reports stable across platforms. */
export const SCORE_DECIMALS = 2

/** The maximum rubric size a scenario may declare. */
export const RUBRIC_MAX_ITEMS = 32

/** Maximum weight accepted per rubric item. */
export const RUBRIC_MAX_WEIGHT = 100

// ---------------------------------------------------------------------------
// Kind: keyword
// ---------------------------------------------------------------------------

/**
 * Case-insensitive, non-overlapping occurrence count of `needle` in
 * `haystack`: every match consumes its own span, so overlapping
 * occurrences (`aa` in `aaa` → 1) are counted once.
 */
export function countKeywordOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0
  const lower = haystack.toLowerCase()
  const target = needle.toLowerCase()
  let count = 0
  let from = 0
  for (;;) {
    const at = lower.indexOf(target, from)
    if (at === -1) break
    count++
    from = at + target.length
  }
  return count
}

function checkKeyword(
  item: KeywordRubricItem,
  observation: RubricObservation
): RubricVerdict {
  const minCount = item.minCount ?? 1
  const count = countKeywordOccurrences(observation.text, item.keyword)
  const times = (n: number): string => `${n} time${n === 1 ? '' : 's'}`
  const passed = count >= minCount
  return {
    itemId: item.id,
    kind: 'keyword',
    criterion: item.criterion,
    weight: item.weight,
    passed,
    reason: passed
      ? `keyword '${item.keyword}' appears ${times(count)} (required ≥ ${minCount})`
      : `keyword '${item.keyword}' appears ${times(count)} but ${minCount} ${minCount === 1 ? 'occurrence is' : 'occurrences are'} required`
  }
}

// ---------------------------------------------------------------------------
// Kind: regex
// ---------------------------------------------------------------------------

/**
 * Build the full-match regex for a rubric item: the pattern is wrapped in
 * a non-capturing group anchored at both ends. `g` and `m` are rejected —
 * they change what "the whole output matched" means.
 */
export function buildFullMatchRegex(pattern: string, flags?: string): RegExp {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'regex pattern must be a non-empty string')
  }
  const flagText = flags ?? ''
  if (flagText.includes('g')) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      "regex flag 'g' is not allowed — rubric regexes match the whole output once"
    )
  }
  if (flagText.includes('m')) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      "regex flag 'm' is not allowed — it would break full-output anchoring"
    )
  }
  if (/[^isuy]/.test(flagText)) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `regex flags '${flagText}' contain invalid characters (allowed: i, s, u, y)`
    )
  }
  try {
    return new RegExp(`^(?:${pattern})$`, flagText)
  } catch (e) {
    throw new SelfImpulseError('INVALID_INPUT', `regex pattern does not compile: ${pattern}`, {
      details: { reason: e instanceof Error ? e.message : String(e) }
    })
  }
}

function checkRegex(
  item: RegexRubricItem,
  observation: RubricObservation
): RubricVerdict {
  const regex = buildFullMatchRegex(item.pattern, item.flags)
  const passed = regex.test(observation.text)
  const flagText = item.flags ?? ''
  return {
    itemId: item.id,
    kind: 'regex',
    criterion: item.criterion,
    weight: item.weight,
    passed,
    reason: passed
      ? `pattern /${item.pattern}/${flagText} matches the whole output`
      : `pattern /${item.pattern}/${flagText} does not match the whole output (${observation.text.length} chars)`
  }
}

// ---------------------------------------------------------------------------
// Kind: json_contains
// ---------------------------------------------------------------------------

/** Render an observed JSON value for verdict reasons, bounded in length. */
function renderObserved(value: unknown): string {
  const json = JSON.stringify(value)
  if (json === undefined) return 'undefined'
  return json.length > 160 ? `${json.slice(0, 159)}…` : json
}

function checkJsonContains(
  item: JsonContainsRubricItem,
  observation: RubricObservation
): RubricVerdict {
  const fail = (reason: string): RubricVerdict => ({
    itemId: item.id,
    kind: 'json_contains',
    criterion: item.criterion,
    weight: item.weight,
    passed: false,
    reason
  })
  const parsed = parseJsonOutput(observation.text)
  if (!parsed.ok) {
    return fail(parsed.reason)
  }
  const looked = lookupJsonPath(parsed.value, item.path)
  if (!looked.ok) {
    return fail(`path '${item.path}' not found: ${looked.reason}`)
  }
  if (item.value === undefined) {
    return {
      itemId: item.id,
      kind: 'json_contains',
      criterion: item.criterion,
      weight: item.weight,
      passed: true,
      reason: `path '${item.path}' resolves to ${renderObserved(looked.value)}`
    }
  }
  if (!jsonValueEquals(looked.value, item.value)) {
    return fail(
      `path '${item.path}' resolves to ${renderObserved(looked.value)}, expected ${renderObserved(item.value)}`
    )
  }
  return {
    itemId: item.id,
    kind: 'json_contains',
    criterion: item.criterion,
    weight: item.weight,
    passed: true,
    reason: `path '${item.path}' resolves to the expected value`
  }
}

// ---------------------------------------------------------------------------
// Kind: length_bounds
// ---------------------------------------------------------------------------

/** Count the output's length in the requested unit. */
export function countLength(text: string, unit: LengthUnit): number {
  if (unit === 'words') {
    const trimmed = text.trim()
    if (trimmed.length === 0) return 0
    return trimmed.split(/\s+/).length
  }
  if (unit === 'lines') {
    if (text.length === 0) return 0
    // Count terminators; a trailing terminator does not open a new line.
    let breaks = 0
    let endsWithTerminator = false
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (ch === '\n' || ch === '\r') {
        breaks++
        if (ch === '\r' && text[i + 1] === '\n') i++
        endsWithTerminator = i === text.length - 1
      } else {
        endsWithTerminator = false
      }
    }
    return endsWithTerminator ? breaks : breaks + 1
  }
  return text.length
}

function checkLengthBounds(
  item: LengthBoundsRubricItem,
  observation: RubricObservation
): RubricVerdict {
  const unit = item.unit ?? 'chars'
  const measured = countLength(observation.text, unit)
  const hasMin = item.min !== undefined
  const hasMax = item.max !== undefined
  const within =
    (!hasMin || measured >= (item.min as number)) &&
    (!hasMax || measured <= (item.max as number))
  const boundsText = `${hasMin ? `≥ ${item.min}` : ''}${hasMin && hasMax ? ' and ' : ''}${hasMax ? `≤ ${item.max}` : ''}`
  return {
    itemId: item.id,
    kind: 'length_bounds',
    criterion: item.criterion,
    weight: item.weight,
    passed: within,
    reason: within
      ? `output is ${measured} ${unit}, within bounds ${boundsText}`
      : `output is ${measured} ${unit}, outside bounds ${boundsText}`
  }
}

// ---------------------------------------------------------------------------
// Kind: tool_used / no_tool_used
// ---------------------------------------------------------------------------

/** Count recorded calls to `tool`; `okOnly` restricts to successful calls. */
export function countToolCalls(
  toolCalls: readonly EvalToolCall[],
  tool: string,
  okOnly: boolean
): number {
  let count = 0
  for (const call of toolCalls) {
    if (call.tool !== tool) continue
    if (okOnly && !call.ok) continue
    count++
  }
  return count
}

function checkToolUsed(
  item: ToolUsedRubricItem,
  observation: RubricObservation
): RubricVerdict {
  const minTimes = item.minTimes ?? 1
  const requireOk = item.requireOk ?? false
  const matched = countToolCalls(observation.toolCalls, item.tool, false)
  const okMatched = requireOk ? countToolCalls(observation.toolCalls, item.tool, true) : matched
  const qualifier = requireOk ? ' successful' : ''
  const passed = okMatched >= minTimes
  return {
    itemId: item.id,
    kind: 'tool_used',
    criterion: item.criterion,
    weight: item.weight,
    passed,
    reason: passed
      ? `tool '${item.tool}' has ${okMatched}${qualifier} recorded call${okMatched === 1 ? '' : 's'} (required ≥ ${minTimes})`
      : `tool '${item.tool}' has ${okMatched}${qualifier} recorded call${okMatched === 1 ? '' : 's'} but ${minTimes} ${minTimes === 1 ? 'call is' : 'calls are'} required`
  }
}

function checkNoToolUsed(
  item: NoToolUsedRubricItem,
  observation: RubricObservation
): RubricVerdict {
  if (item.tool === undefined) {
    const total = observation.toolCalls.length
    const names = observation.toolCalls
      .map((c) => c.tool)
      .slice(0, 5)
      .join(', ')
    return {
      itemId: item.id,
      kind: 'no_tool_used',
      criterion: item.criterion,
      weight: item.weight,
      passed: total === 0,
      reason:
        total === 0
          ? 'no tool calls were recorded'
          : `${total} tool call${total === 1 ? ' was' : 's were'} recorded (${names})`
    }
  }
  const matched = countToolCalls(observation.toolCalls, item.tool, false)
  const passed = matched === 0
  return {
    itemId: item.id,
    kind: 'no_tool_used',
    criterion: item.criterion,
    weight: item.weight,
    passed,
    reason: passed
      ? `tool '${item.tool}' was not used`
      : `tool '${item.tool}' was used ${matched} time${matched === 1 ? '' : 's'}`
  }
}

// ---------------------------------------------------------------------------
// Kind: max_turns
// ---------------------------------------------------------------------------

function checkMaxTurns(
  item: MaxTurnsRubricItem,
  observation: RubricObservation
): RubricVerdict {
  const passed = observation.turns <= item.max
  return {
    itemId: item.id,
    kind: 'max_turns',
    criterion: item.criterion,
    weight: item.weight,
    passed,
    reason: passed
      ? `the run used ${observation.turns} turn${observation.turns === 1 ? '' : 's'} (ceiling ${item.max})`
      : `the run used ${observation.turns} turns, above the ceiling of ${item.max}`
  }
}

// ---------------------------------------------------------------------------
// Dispatch + weighted score
// ---------------------------------------------------------------------------

/** Apply one rubric item. Total: scenario validation happened at intake. */
export function checkRubricItem(
  item: RubricItem,
  observation: RubricObservation
): RubricVerdict {
  switch (item.kind) {
    case 'keyword':
      return checkKeyword(item, observation)
    case 'regex':
      return checkRegex(item, observation)
    case 'json_contains':
      return checkJsonContains(item, observation)
    case 'length_bounds':
      return checkLengthBounds(item, observation)
    case 'tool_used':
      return checkToolUsed(item, observation)
    case 'no_tool_used':
      return checkNoToolUsed(item, observation)
    case 'max_turns':
      return checkMaxTurns(item, observation)
  }
}

/** Round to the harness's score precision. */
export function roundScore(score: number): number {
  const factor = 10 ** SCORE_DECIMALS
  return Math.round(score * factor) / factor
}

/**
 * The weighted score over verdicts: `100 · Σ(weightᵢ·passedᵢ) / Σ(weightᵢ)`.
 * An empty verdict list scores 0 — a rubric with no criteria cannot earn
 * anything (scenario validation enforces non-empty rubrics anyway).
 */
export function weightedScore(verdicts: readonly RubricVerdict[]): number {
  let totalWeight = 0
  let earned = 0
  for (const verdict of verdicts) {
    totalWeight += verdict.weight
    if (verdict.passed) earned += verdict.weight
  }
  if (totalWeight <= 0) return 0
  return roundScore((100 * earned) / totalWeight)
}

/**
 * Apply a whole rubric to one observation: one verdict per item (in rubric
 * order) plus the weighted score and the all-passed flag.
 */
export function applyRubric(
  rubric: readonly RubricItem[],
  observation: RubricObservation
): EvalRunResult {
  const verdicts: RubricVerdict[] = []
  for (const item of rubric) {
    verdicts.push(checkRubricItem(item, observation))
  }
  const score = weightedScore(verdicts)
  const passed = verdicts.length > 0 && verdicts.every((v) => v.passed)
  return { verdicts, score, passed }
}
