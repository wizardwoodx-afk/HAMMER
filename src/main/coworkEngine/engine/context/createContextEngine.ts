/**
 * The context engine factory — the runtime's single integration surface for
 * F3 (Spec §3.3).
 *
 * `createContextEngine(deps)` bundles the assembler, the compactor and the
 * budget watcher behind one `tick(input, state)` call that the runtime
 * makes before EVERY model call:
 *
 * 1. **assemble** — build the stable-prefix prompt from the input;
 * 2. **maybeCompact** — when the fill ratio crosses
 *    `runConfig.compactionThresholdRatio`, compact once and re-assemble
 *    (exactly one re-assembly per tick; the cross-tick attempt counter is
 *    the anti-thrash budget);
 * 3. **check budget** — track the final ratio against the window and emit
 *    once-per-band `context.budget_warning` events;
 * 4. **return** the final prompt plus everything the runtime must persist
 *    (next history projection, next attempt counter).
 *
 * Thrash surfaces as `CompactionThrashError` — the runtime pauses and asks
 * the user to narrow scope (or the economics governor degrades first).
 */

import { Compactor, degradationHints, raiseThrash } from "./compaction";
import { ContextAssembler } from "./assembly";
import { ContextBudgetWatcher } from "./budget";
import type {
  AssembledPrompt,
  CompactionOutcome,
  CompactionState,
  ContextDeps,
  ContextEngineState,
  ContextInput,
  ContextTickOptions,
  ContextTickResult,
  DegradationHint,
} from "./types";
import {
  DEFAULT_WARN_RATIO,
  roundRatio,
  validateContextEngineState,
  validateContextInput,
} from "./types";

/**
 * The composed context engine.
 *
 * The three components stay exposed (`assembler`, `compactor`, `watcher`)
 * because tooling and tests address them directly; production code should
 * go through {@link ContextEngine.tick} exclusively so assembly,
 * compaction and budget stay in lockstep.
 */
export interface ContextEngine {
  /** Stable-prefix prompt assembler. */
  readonly assembler: ContextAssembler;
  /** Threshold compactor (small-model summaries). */
  readonly compactor: Compactor;
  /** Fill-ratio band watcher (context.budget_warning). */
  readonly watcher: ContextBudgetWatcher;
  /**
   * Run one context-management turn.
   *
   * @param input - the per-turn assembly input (history projection, config).
   * @param state - per-run engine state (compaction attempt counter).
   * @param options - `signal` (cancellation), `dryRun` (decision-only —
   *   evaluate the compaction branch without the model call).
   * @returns the final prompt and the state updates to persist.
   * @throws {ValidationError} on malformed input/state.
   * @throws {CompactionThrashError} when compaction cannot keep the run
   *   under the window (attempts exhausted, nothing left to summarize, or
   *   provably futile — see compaction.ts).
   */
  tick(
    input: ContextInput,
    state: ContextEngineState,
    options?: ContextTickOptions,
  ): Promise<ContextTickResult & { degradationHints?: DegradationHint[] }>;
}

/**
 * Build a context engine from shared dependencies.
 *
 * One engine per process is the intended shape: components are stateless
 * across runs (per-run state lives in the watcher's band map and in the
 * runtime's tick arguments).
 *
 * @param deps - gateway, clock and optional event callbacks (one bundle
 *   shared by all three components so their events interleave correctly).
 * @returns the composed engine.
 */
export function createContextEngine(deps: ContextDeps): ContextEngine {
  const assembler = new ContextAssembler(deps);
  const compactor = new Compactor(deps);
  const watcher = new ContextBudgetWatcher({ events: deps.events });

  return {
    assembler,
    compactor,
    watcher,

    async tick(
      input: ContextInput,
      state: ContextEngineState,
      options: ContextTickOptions = {},
    ): Promise<ContextTickResult & { degradationHints?: DegradationHint[] }> {
      validateContextInput(input);
      validateContextEngineState(state);

      // (1) First assembly.
      const first: AssembledPrompt = assembler.assemble(input);
      const window = input.runConfig.contextWindowTokens;
      const firstRatio = roundRatio(first.tokens / window);

      // (2) Compaction check — only when the fill ratio demands it.
      let prompt: AssembledPrompt = first;
      let compacted = false;
      let attempts = state.compactionAttempts;
      let nextHistory: ContextTickResult["nextHistory"];
      let compaction: CompactionOutcome | undefined;

      if (firstRatio >= input.runConfig.compactionThresholdRatio) {
        const trigger: CompactionState = {
          runId: input.runId,
          usage: { ratio: firstRatio },
          compactionAttempts: attempts,
          config: input.runConfig,
        };
        const outcome = await compactor.maybeCompact(trigger, input, {
          signal: options.signal,
          dryRun: options.dryRun,
        });
        compaction = outcome;
        if (outcome.thrash) {
          // Anti-thrash contract: surface, never loop. The economics
          // governor may intercept and degrade before the user sees this.
          raiseThrash(outcome, {
            runId: input.runId,
            attempts: attempts + 1,
            maxAttempts: input.runConfig.maxCompactionAttempts,
            ratio: firstRatio,
            threshold: input.runConfig.compactionThresholdRatio,
          });
        }
        if (outcome.compacted && outcome.summaryLine && outcome.nextHistory) {
          compacted = true;
          attempts += 1;
          nextHistory = outcome.nextHistory;
          // Re-assemble ONCE with the post-compaction projection; the
          // summary line's seq is the ledger seq the runtime will assign to
          // the context.compacted event it appends for this tick.
          prompt = assembler.assemble({
            ...input,
            history: nextHistory,
            seq: outcome.summaryLine.seq,
          });
        }
      }

      // (3) Budget band check on the FINAL prompt (post-compaction when it
      // fired — the number the dashboard and the warnings must agree on).
      const budget = watcher.check({
        runId: input.runId,
        spentTokens: prompt.tokens,
        maxTokens: window,
        warnAtRatio: input.runConfig.budget?.warnAtRatio ?? DEFAULT_WARN_RATIO,
      });

      // (4) Hand back the final prompt + persistence deltas. When the
      // final prompt still sits at/above the warn band, attach degradation
      // hints for the economics governor (cheapest-first).
      const hints = budget.warn ? degradationHints(prompt) : undefined;
      return {
        prompt,
        compacted,
        ratio: budget.ratio,
        warned: budget.warn,
        nextAttempts: attempts,
        ...(nextHistory !== undefined ? { nextHistory } : {}),
        ...(compaction !== undefined ? { compaction } : {}),
        ...(hints !== undefined ? { degradationHints: hints } : {}),
      };
    },
  };
}
