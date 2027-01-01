/**
 * SelfImpulse — evals: the runner.
 *
 * `EvalRunner` executes one scenario through the injected `EvalTurnRunner`
 * port and turns the executed turn into a scored, persisted, receipted run
 * record:
 *
 * ```text
 * validate scenario ─▶ mint run id ─▶ run the port under a deadline ─▶
 * apply the rubric ─▶ record (event + mirror) ─▶ receipt (turn_completed)
 * ```
 *
 * ## The port
 *
 * The eval port is a minimal turn seam: `{ coworkerId, prompt, maxTokens? }`
 * in, `EvalTurnObservation` (text + usage) out, extended with two optional
 * fields the eval harness records when the host can observe them: the
 * tool-call trace and the engine turn count. Any host runtime can satisfy
 * it structurally (a port that cannot observe tools reports none; a turn
 * that did not loop is one turn).
 *
 * ## Failure semantics
 *
 * A run never throws for the *turn's* sake: a port rejection or a missed
 * scenario deadline settles as a persisted `status: 'error'` run with a
 * zero score and no verdicts — failing runs must feed pass-rate and
 * flakiness aggregates, not crash the harness. `run` throws only for
 * caller mistakes (a malformed scenario, an unknown `rerunOf`) —
 * `INVALID_INPUT` / `NOT_FOUND`, before anything executes.
 *
 * ## Receipts
 *
 * When a receipt port is supplied, every *completed* run appends one
 * receipt with the subject `eval:<scenarioId>:<runId>` scoping it to the
 * harness and the payload carrying the score, verdict count and cost. The
 * actor is the evaluated coworker. Error runs are not receipted as
 * completed turns; they remain durable run records only.
 */

import { z } from 'zod'
import { SelfImpulseError } from '@shared/contracts'
import { applyRubric } from './rubric'
import type { EvalStore } from './store'
import type { EvalRunRecord, EvalScenario, EvalToolCall, EvalTurnObservation } from './types'
import { zeroEvalUsage } from './types'
import {
  assertEvalRunId,
  assertScenarioId,
  mintEvalRunId,
  RUN_OUTPUT_MAX_CHARS,
  RUN_PROMPT_MAX_CHARS,
  RUN_TOOL_CALLS_MAX,
  validateEvalScenario
} from './validation'

// ---------------------------------------------------------------------------
// The eval turn port
// ---------------------------------------------------------------------------

/** What the harness sends to the turn port. */
export interface EvalTurnInput {
  /** The coworker whose turn is evaluated. */
  coworkerId: string
  /** The scenario's instructions. */
  prompt: string
  /** Optional provider max-tokens hint. */
  maxTokens?: number
}

/**
 * The port the harness consumes. A host runtime adapts its turn lifecycle to
 * this shape; ports that can observe the turn's tool calls and engine turn
 * count report them through the optional observation fields.
 */
export interface EvalTurnRunner {
  runTurn(input: EvalTurnInput): Promise<EvalTurnObservation>
}

/** One receipt the harness appends through its receipt port. */
export interface EvalReceiptInput {
  kind: 'turn_completed'
  actor: { kind: 'coworker'; id: string }
  subject: string
  payload: Record<string, unknown>
}

/** The narrow receipt port (the real chain lives in the composition root). */
export interface EvalReceiptPort {
  append(input: EvalReceiptInput): Promise<{ id: string }>
}

/** Runtime contract for what the port may answer with. */
const zObservation = z.object({
  text: z.string().max(RUN_OUTPUT_MAX_CHARS),
  usage: z.object({
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    costMicros: z.number().int().min(0)
  }),
  toolCalls: z
    .array(z.object({ tool: z.string().min(1).max(128), ok: z.boolean() }))
    .max(RUN_TOOL_CALLS_MAX)
    .optional(),
  turns: z.number().int().min(1).max(1000).optional()
})

// ---------------------------------------------------------------------------
// Run options
// ---------------------------------------------------------------------------

/** Everything a run needs besides the scenario itself. */
export interface EvalRunOptions {
  /** The coworker whose turn is evaluated (`cwk_…`). */
  coworkerId: string
  /** Provider max-tokens hint forwarded to the port. */
  maxTokens?: number
  /**
   * Mark this run as a re-execution of a previous run (flakiness
   * measurement). Must reference a recorded run of the same scenario.
   */
  rerunOf?: string
}

/** What the deadline race produced. */
type Executed =
  | { ok: true; observation: EvalTurnObservation }
  | { ok: false; error: { code: string; message: string } }

// ---------------------------------------------------------------------------
// EvalRunner
// ---------------------------------------------------------------------------

/**
 * The evaluation harness front door. Construct with the turn port, the run
 * store and (optionally) the receipt port; `run` executes one scenario once.
 *
 * Runs are serialized through an internal chain per runner instance:
 * concurrent `run` calls queue (run ids stay time-sortable and the event
 * log stays ordered).
 */
export class EvalRunner {
  readonly #runner: EvalTurnRunner
  readonly #store: EvalStore
  readonly #receipts: EvalReceiptPort | null
  readonly #now: () => number
  /** Serializes runs; seq order in the log matches execution order. */
  #tail: Promise<unknown> = Promise.resolve()

  constructor(opts: {
    runner: EvalTurnRunner
    store: EvalStore
    receipts?: EvalReceiptPort
    now?: () => number
  }) {
    if (!opts?.runner || !opts?.store) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'EvalRunner requires a turn runner and an eval store'
      )
    }
    this.#runner = opts.runner
    this.#store = opts.store
    this.#receipts = opts.receipts ?? null
    this.#now = opts.now ?? Date.now
  }

  /** Resolves once the store's boot replay finished. */
  ready(): Promise<void> {
    return this.#store.ready()
  }

  /**
   * Execute one scenario once and return the recorded run — completed or
   * errored. Throws `INVALID_INPUT` for a malformed scenario or options
   * and `NOT_FOUND` for a `rerunOf` that was never recorded (or belongs
   * to a different scenario); never throws for the turn's own failures.
   */
  async run(scenario: EvalScenario, options: EvalRunOptions): Promise<EvalRunRecord> {
    const validated = validateEvalScenario(scenario)
    this.#assertOptions(options)
    return this.#enqueue(() => this.#runLocked(validated, options))
  }

  /**
   * Execute a suite sequentially, returning every run record in input
   * order. A malformed scenario aborts the suite (`INVALID_INPUT`) —
   * half-evaluated suites with silent holes are worse than a loud stop.
   */
  async runSuite(
    scenarios: readonly EvalScenario[],
    options: EvalRunOptions
  ): Promise<EvalRunRecord[]> {
    if (!Array.isArray(scenarios)) {
      throw new SelfImpulseError('INVALID_INPUT', 'scenarios must be an array')
    }
    const records: EvalRunRecord[] = []
    for (const scenario of scenarios) {
      records.push(await this.run(scenario, options))
    }
    return records
  }

  // ─────────────────────────────────────────────────────────────────────
  // Internals
  // ─────────────────────────────────────────────────────────────────────

  /** Validate run options before anything executes. */
  #assertOptions(options: EvalRunOptions): void {
    if (!options || typeof options !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', 'run options must be an object')
    }
    if (typeof options.coworkerId !== 'string' || options.coworkerId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'coworkerId must be a coworker id')
    }
    if (
      options.maxTokens !== undefined &&
      (!Number.isInteger(options.maxTokens) || options.maxTokens < 1 || options.maxTokens > 1_000_000)
    ) {
      throw new SelfImpulseError('INVALID_INPUT', 'maxTokens must be a positive integer')
    }
    if (options.rerunOf !== undefined) assertEvalRunId(options.rerunOf, 'rerunOf')
  }

  /** Serialize concurrent runs onto one queue. */
  #enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn, fn)
    this.#tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** The single-run body, already serialized. */
  async #runLocked(scenario: EvalScenario, options: EvalRunOptions): Promise<EvalRunRecord> {
    // Rerun lineage must point at a recorded run of this very scenario.
    let rerunOf: string | null = null
    if (options.rerunOf !== undefined) {
      const prior = await this.#store.get(options.rerunOf)
      if (prior === null) {
        throw new SelfImpulseError('NOT_FOUND', `rerunOf ${options.rerunOf} was never recorded`)
      }
      if (prior.scenarioId !== scenario.id) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `rerunOf ${options.rerunOf} belongs to scenario '${prior.scenarioId}', not '${scenario.id}'`
        )
      }
      rerunOf = options.rerunOf
    }

    const runId = mintEvalRunId(this.#now())
    const startedAtMs = this.#now()
    const startedAt = new Date(startedAtMs).toISOString()

    const executed = await this.#execute(scenario, options)

    const finishedAtMs = this.#now()
    let record: EvalRunRecord
    if (executed.ok) {
      const result = applyRubric(scenario.rubric, {
        text: executed.observation.text,
        toolCalls: executed.observation.toolCalls ?? [],
        turns: executed.observation.turns ?? 1
      })
      record = {
        id: runId,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        coworkerId: options.coworkerId,
        startedAt,
        finishedAt: new Date(finishedAtMs).toISOString(),
        durationMs: finishedAtMs - startedAtMs,
        status: 'completed',
        prompt: scenario.instructions,
        outputText: executed.observation.text,
        toolCalls: executed.observation.toolCalls ?? [],
        turns: executed.observation.turns ?? 1,
        usage: executed.observation.usage,
        verdicts: result.verdicts,
        score: result.score,
        passed: result.passed,
        error: null,
        receiptId: null,
        rerunOf
      }
    } else {
      record = {
        id: runId,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        coworkerId: options.coworkerId,
        startedAt,
        finishedAt: new Date(finishedAtMs).toISOString(),
        durationMs: finishedAtMs - startedAtMs,
        status: 'error',
        prompt: scenario.instructions,
        outputText: '',
        toolCalls: [],
        turns: 0,
        usage: zeroEvalUsage(),
        verdicts: [],
        score: 0,
        passed: false,
        error: executed.error,
        receiptId: null,
        rerunOf
      }
    }

    // Durable record first (the eval ledger is the source of truth); the
    // receipt is the signed audit note that follows it.
    const stored = await this.#store.record(record)
    if (stored.status !== 'completed' || this.#receipts === null) return stored

    const receipt = await this.#receipts.append({
      kind: 'turn_completed',
      actor: { kind: 'coworker', id: options.coworkerId },
      subject: `eval:${scenario.id}:${runId}`,
      payload: {
        runId,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        coworkerId: options.coworkerId,
        status: 'completed',
        score: record.score,
        passed: record.passed,
        verdicts: record.verdicts.length,
        turns: record.turns,
        inputTokens: record.usage.inputTokens,
        outputTokens: record.usage.outputTokens,
        costMicros: record.usage.costMicros,
        durationMs: record.durationMs
      }
    })
    return this.#store.attachReceipt(runId, receipt.id)
  }

  /**
   * Race the port call against the scenario deadline. The timer is always
   * cleared; a port that outlives its deadline has its eventual settlement
   * swallowed (the run has already been recorded as errored).
   */
  async #execute(scenario: EvalScenario, options: EvalRunOptions): Promise<Executed> {
    const input: EvalTurnInput = {
      coworkerId: options.coworkerId,
      prompt: scenario.instructions
    }
    if (options.maxTokens !== undefined) input.maxTokens = options.maxTokens

    let timer: ReturnType<typeof setTimeout> | null = null
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new SelfImpulseError(
            'TURN_FAILED',
            `scenario '${scenario.id}' did not settle within its ${scenario.timeoutMs}ms deadline`
          )
        )
      }, scenario.timeoutMs)
    })

    let settled: EvalTurnObservation
    try {
      settled = await Promise.race([this.#runner.runTurn(input), deadline])
    } catch (e) {
      return {
        ok: false,
        error: {
          code: e instanceof SelfImpulseError ? e.code : 'INTERNAL',
          message: e instanceof Error ? e.message : String(e)
        }
      }
    } finally {
      if (timer !== null) clearTimeout(timer)
    }

    const parsed = zObservation.safeParse(settled)
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: 'INTERNAL',
          message: `turn port returned an invalid observation: ${parsed.error.issues
            .map((issue) => issue.message)
            .join('; ')}`
        }
      }
    }
    const observation: EvalTurnObservation = {
      text: parsed.data.text,
      usage: parsed.data.usage,
      toolCalls: (parsed.data.toolCalls ?? []) as EvalToolCall[],
      turns: parsed.data.turns ?? 1
    }
    return { ok: true, observation }
  }
}

/** Bound re-export so callers can size prompts before running. */
export const EVAL_PROMPT_MAX_CHARS = RUN_PROMPT_MAX_CHARS
