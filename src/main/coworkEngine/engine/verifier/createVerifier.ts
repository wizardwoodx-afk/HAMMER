/**
 * Verifier factory — composition entry point for the three-horizon Verifier
 * Loop (Spec §5.4 U4).
 *
 * Wires the default event reader (empty — the runtime injects the storage-
 * backed one) and returns the {@link Verifier} facade the composition root
 * and the runtime orchestrator consume. The facade hides the class layout so
 * callers never construct horizons individually.
 */

import { ValidationError } from "../shared/errors";
import type {
  CollectEvidenceInput,
  FailureCluster,
  GradeInput,
  GradeOutcome,
  InnerSummary,
  LedgerEventInput,
  MineInput,
  MineResult,
  OuterEvidence,
  VerifierDeps,
} from "./types";
import { EMPTY_EVENT_READER } from "./types";
import { InnerVerifier } from "./inner";
import { OuterVerifier } from "./outer";
import { MetaMiner } from "./meta";

/**
 * The verifier surface exposed to the runtime: the three horizons plus
 * convenience delegates for the common calls (so callers can use the facade
 * without reaching into `.outer` / `.meta`).
 */
export interface Verifier {
  /** Horizon 1 object (fold + validated `verifier.inner` emission). */
  readonly inner: InnerVerifier;
  /** Horizon 2 object (evidence collection + grading pass). */
  readonly outer: OuterVerifier;
  /** Horizon 3 object (cross-run failure mining). */
  readonly meta: MetaMiner;
  /** Standalone inner-summary fold (see `summarizeInner`). */
  summarizeInner(events: readonly LedgerEventInput[]): InnerSummary;
  /** Read-only evidence collection (see `collectEvidence`). */
  collectEvidence(input: CollectEvidenceInput): Promise<OuterEvidence>;
  /** Per-run grading pass (see `OuterVerifier.grade`). */
  grade(input: GradeInput): Promise<GradeOutcome>;
  /** Cross-run mining pass (see `MetaMiner.mine`). */
  mine(input?: MineInput): Promise<FailureCluster[]>;
  /** Cross-run mining with pass statistics (see `MetaMiner.mineDetailed`). */
  mineDetailed(input?: MineInput): Promise<MineResult>;
}

/**
 * Create the Verifier Loop facade.
 *
 * @param deps - Injected capabilities. `gateway`, `fs`, `memory`, `runs` and
 *        `clock` are required; `events` (ledger emission callbacks) and
 *        `eventReader` (cross-run ledger access) are optional — without an
 *        event reader the meta miner degrades to run-record failure fields,
 *        and without `events` nothing is emitted to the ledger.
 * @returns The wired {@link Verifier} facade.
 * @throws {ValidationError} When a required dependency is missing.
 * @example
 * ```ts
 * const verifier = createVerifier({ gateway, fs, memory, runs, clock, events, eventReader });
 * const evidence = await verifier.collectEvidence({ workspaceRoot, plan, events: ledgerEvents });
 * const outcome = await verifier.grade({ goal, plan, evidence, answer, runId });
 * if (outcome.repairAttempted) await replan(outcome.suggestedFix ?? "");
 * ```
 */
export function createVerifier(deps: VerifierDeps): Verifier {
  if (!deps) {
    throw new ValidationError("verifier.deps", "verifier deps are required");
  }
  if (!deps.gateway) {
    throw new ValidationError("verifier.deps", "verifier deps require a gateway (IGateway)");
  }
  if (!deps.fs) {
    throw new ValidationError("verifier.deps", "verifier deps require a host fs (HostFs)");
  }
  if (!deps.memory) {
    throw new ValidationError("verifier.deps", "verifier deps require a memory store (MemoryStore)");
  }
  if (!deps.runs) {
    throw new ValidationError("verifier.deps", "verifier deps require a run store (RunStore)");
  }
  if (!deps.clock) {
    throw new ValidationError("verifier.deps", "verifier deps require a clock (HostTime)");
  }

  const inner = new InnerVerifier(deps);
  const outer = new OuterVerifier(deps);
  const meta = new MetaMiner({ ...deps, eventReader: deps.eventReader ?? EMPTY_EVENT_READER });

  return {
    inner,
    outer,
    meta,
    summarizeInner: (events) => inner.summarize(events),
    collectEvidence: (input) => outer.collectEvidence(input),
    grade: (input) => outer.grade(input),
    mine: (input) => meta.mine(input),
    mineDetailed: (input) => meta.mineDetailed(input),
  };
}
