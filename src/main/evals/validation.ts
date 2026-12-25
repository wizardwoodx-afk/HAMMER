/**
 * SelfImpulse — evals: runtime contracts for scenarios and run records.
 *
 * Everything that crosses a boundary — a scenario handed to the runner,
 * a run record replayed from the event log, a mirror document read from
 * disk — passes through a Zod contract in this file. Validation is the
 * intake gate: a scenario whose rubric cannot be evaluated (a regex that
 * does not compile, a JSON path with broken syntax, an empty bounds pair,
 * a duplicate item id) is rejected here, before any turn is spent.
 *
 * Run ids are minted here too, in the exact shared id format with an
 * `eval_` prefix (10 base-31 timestamp chars + 14 random chars), so they are
 * sortable by creation time and collision-resistant without squatting
 * another entity's shared prefix.
 */

import { SelfImpulseError, zId, zIsoDate, zJson } from '@shared/contracts'
import { z } from 'zod'
import { buildFullMatchRegex } from './rubric'
import { requireJsonPath } from './jsonPath'
import type { EvalRunId, EvalScenario, EvalRunRecord, EvalsFileState } from './types'

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/** Default scenario deadline when a caller omits one. */
export const DEFAULT_SCENARIO_TIMEOUT_MS = 120_000

/** Shortest legal scenario deadline. */
export const MIN_SCENARIO_TIMEOUT_MS = 100

/** Longest legal scenario deadline. */
export const MAX_SCENARIO_TIMEOUT_MS = 600_000

/** Longest legal rubric item id. */
export const RUBRIC_ITEM_ID_MAX_CHARS = 64

/** Maximum tags per scenario. */
export const SCENARIO_TAGS_MAX = 8

/** Maximum tool calls recorded per run. */
export const RUN_TOOL_CALLS_MAX = 200

/** Maximum verdicts per run (mirrors the rubric ceiling). */
export const RUN_VERDICTS_MAX = 32

/** Longest output text accepted in a run record. */
export const RUN_OUTPUT_MAX_CHARS = 200_000

/** Longest prompt accepted in a run record. */
export const RUN_PROMPT_MAX_CHARS = 20_000

// ---------------------------------------------------------------------------
// Eval run id minting
// ---------------------------------------------------------------------------

const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const EVAL_ID_RANDOM_LEN = 14

/** True when `id` is a minted eval run id (`eval_` + 24 base-31 chars). */
export function isEvalRunId(id: string): boolean {
  return typeof id === 'string' && /^eval_[0-9a-z]{24}$/.test(id)
}

/** Assert the id is a minted eval run id; throws `INVALID_INPUT` otherwise. */
export function assertEvalRunId(id: string, label = 'runId'): void {
  if (!isEvalRunId(id)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be an eval_ id`, {
      details: { [label]: id }
    })
  }
}

/**
 * Mint a fresh eval run id: `eval_` + 10 chars of base-31 milliseconds
 * + 14 chars of cryptographic randomness. The clock is a parameter so tests
 * are deterministic.
 */
export function mintEvalRunId(now: number): EvalRunId {
  let ts = ''
  let t = now
  for (let i = 0; i < 10; i++) {
    ts = ID_ALPHABET[t % 31] + ts
    t = Math.floor(t / 31)
  }
  const bytes = new Uint8Array(EVAL_ID_RANDOM_LEN)
  globalThis.crypto.getRandomValues(bytes)
  let rnd = ''
  for (let i = 0; i < EVAL_ID_RANDOM_LEN; i++) {
    rnd += ID_ALPHABET[bytes[i] % 31]
  }
  return `eval_${ts}${rnd}`
}

// ---------------------------------------------------------------------------
// Scenario contracts
// ---------------------------------------------------------------------------

const zRubricItemId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'rubric item id must be a short lowercase slug')

const zRubricBase = {
  id: zRubricItemId,
  criterion: z.string().min(1).max(500),
  weight: z.number().int().min(1).max(100)
}

const zKeywordItem = z.object({
  ...zRubricBase,
  kind: z.literal('keyword'),
  keyword: z.string().min(1).max(200),
  minCount: z.number().int().min(1).max(1000).optional()
})

const zRegexItem = z.object({
  ...zRubricBase,
  kind: z.literal('regex'),
  pattern: z.string().min(1).max(1000),
  flags: z
    .string()
    .regex(/^[imsuy]{0,4}$/, 'regex flags may only combine i, m, s, u, y')
    .optional()
})

const zJsonContainsItem = z.object({
  ...zRubricBase,
  kind: z.literal('json_contains'),
  path: z.string().min(1).max(512),
  value: zJson.optional()
})

const zLengthBoundsItem = z
  .object({
    ...zRubricBase,
    kind: z.literal('length_bounds'),
    min: z.number().int().min(0).max(1_000_000).optional(),
    max: z.number().int().min(0).max(1_000_000).optional(),
    unit: z.enum(['chars', 'words', 'lines']).optional()
  })
  .refine((item) => item.min !== undefined || item.max !== undefined, {
    message: 'length_bounds needs at least one of min or max'
  })
  .refine((item) => item.min === undefined || item.max === undefined || item.min <= item.max, {
    message: 'length_bounds min must not exceed max'
  })

const zToolUsedItem = z.object({
  ...zRubricBase,
  kind: z.literal('tool_used'),
  tool: z.string().min(1).max(128),
  minTimes: z.number().int().min(1).max(100).optional(),
  requireOk: z.boolean().optional()
})

const zNoToolUsedItem = z.object({
  ...zRubricBase,
  kind: z.literal('no_tool_used'),
  tool: z.string().min(1).max(128).optional()
})

const zMaxTurnsItem = z.object({
  ...zRubricBase,
  kind: z.literal('max_turns'),
  max: z.number().int().min(1).max(1000)
})

const zRubricItem = z.discriminatedUnion('kind', [
  zKeywordItem,
  zRegexItem,
  zJsonContainsItem,
  zLengthBoundsItem,
  zToolUsedItem,
  zNoToolUsedItem,
  zMaxTurnsItem
])

const zEvalScenario = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{2,95}$/, 'scenario id must be a lowercase slug'),
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(2000),
    instructions: z.string().min(1).max(20_000),
    rubric: z.array(zRubricItem).min(1).max(32),
    timeoutMs: z.number().int().min(MIN_SCENARIO_TIMEOUT_MS).max(MAX_SCENARIO_TIMEOUT_MS),
    tags: z
      .array(z.string().regex(/^[a-z0-9-]{1,32}$/))
      .max(SCENARIO_TAGS_MAX)
      .optional()
  })
  .superRefine((scenario, ctx) => {
    const ids = new Set<string>()
    for (const item of scenario.rubric) {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `rubric item id '${item.id}' is used more than once`
        })
      }
      ids.add(item.id)
      if (item.kind === 'regex') {
        try {
          buildFullMatchRegex(item.pattern, item.flags)
        } catch (e) {
          ctx.addIssue({
            code: 'custom',
            message: `rubric item '${item.id}' has an unusable regex: ${e instanceof Error ? e.message : String(e)}`
          })
        }
      }
      if (item.kind === 'json_contains') {
        try {
          requireJsonPath(item.path)
        } catch (e) {
          ctx.addIssue({
            code: 'custom',
            message: `rubric item '${item.id}' has an invalid JSON path: ${e instanceof Error ? e.message : String(e)}`
          })
        }
      }
    }
  })

/**
 * Validate a scenario at intake. Throws `INVALID_INPUT` with every issue
 * listed; returns the scenario typed for the harness. Regex patterns are
 * compiled and JSON paths parsed here so a run can never fail on a
 * malformed rubric after the fact.
 */
export function validateEvalScenario(raw: unknown): EvalScenario {
  const parsed = zEvalScenario.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('INVALID_INPUT', 'eval scenario failed validation', {
      details: { issues: parsed.error.issues.map((issue) => issue.message) }
    })
  }
  return parsed.data as EvalScenario
}

/** Assert a scenario id's shape (join key for reports and receipt subjects). */
export function assertScenarioId(id: string, label = 'scenarioId'): void {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,95}$/.test(id)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a lowercase slug id`, {
      details: { [label]: id }
    })
  }
}

// ---------------------------------------------------------------------------
// Run record contracts
// ---------------------------------------------------------------------------

const zEvalRunError = z.object({
  code: z.string().min(1).max(64),
  message: z.string().min(1).max(2000)
})

const zRubricVerdict = z.object({
  itemId: zRubricItemId,
  kind: z.enum([
    'keyword',
    'regex',
    'json_contains',
    'length_bounds',
    'tool_used',
    'no_tool_used',
    'max_turns'
  ]),
  criterion: z.string().min(1).max(500),
  weight: z.number().int().min(1).max(100),
  passed: z.boolean(),
  reason: z.string().min(1).max(2000)
})

const zEvalRunRecord = z.object({
  id: z.string().regex(/^eval_[0-9a-z]{24}$/, 'run id must be a minted eval_ id'),
  scenarioId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,95}$/),
  scenarioName: z.string().min(1).max(120),
  coworkerId: zId('cwk'),
  startedAt: zIsoDate,
  finishedAt: zIsoDate,
  durationMs: z.number().int().min(0),
  status: z.enum(['completed', 'error']),
  prompt: z.string().min(1).max(RUN_PROMPT_MAX_CHARS),
  outputText: z.string().max(RUN_OUTPUT_MAX_CHARS),
  toolCalls: z
    .array(z.object({ tool: z.string().min(1).max(128), ok: z.boolean() }))
    .max(RUN_TOOL_CALLS_MAX),
  turns: z.number().int().min(0).max(1000),
  usage: z.object({
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    costMicros: z.number().int().min(0)
  }),
  verdicts: z.array(zRubricVerdict).max(RUN_VERDICTS_MAX),
  score: z.number().min(0).max(100),
  passed: z.boolean(),
  error: zEvalRunError.nullable(),
  receiptId: z
    .string()
    .regex(/^rct_[0-9a-z]{10,32}$/)
    .nullable(),
  rerunOf: z
    .string()
    .regex(/^eval_[0-9a-z]{24}$/)
    .nullable()
})

/** Validate a persisted run record; throws `STORAGE_CORRUPT` on drift. */
export function validateEvalRunRecord(raw: unknown): EvalRunRecord {
  const parsed = zEvalRunRecord.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'eval run record failed validation', {
      details: { issues: parsed.error.issues.map((issue) => issue.message) }
    })
  }
  return parsed.data as EvalRunRecord
}

// ---------------------------------------------------------------------------
// Mirror state contract
// ---------------------------------------------------------------------------

const zEvalsFileState = z.object({
  runs: z.record(z.string(), zEvalRunRecord)
})

/** A real empty state: no runs. */
export function emptyEvalsFileState(): EvalsFileState {
  return { runs: {} }
}

/** Validate the mirror document read from disk; throws on drift. */
export function validateEvalsFileState(raw: unknown): EvalsFileState {
  const parsed = zEvalsFileState.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'evals state file failed validation', {
      details: { issues: parsed.error.issues.map((issue) => issue.message) }
    })
  }
  return parsed.data as EvalsFileState
}
