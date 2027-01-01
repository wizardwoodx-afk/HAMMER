/**
 * EvolutionLoop — the DGM propose→evaluate→gate→archive cycle
 * (arXiv:2505.22954) with ReHarness (arXiv:2610.12668) guardrails: HITL
 * approval routing for high-risk patches, cost/token budgets, parallel
 * candidate evaluation and checkpoint resumability. Every stage emits
 * events on the EventBus and appends signed entries to the TamperEvidentLog.
 */
import { EventBus } from '../../core/eventbus/bus.js';
import { CancelledError, toRsiralsError } from '../../core/errors/index.js';
import { ApprovalRequiredError, EvolutionLoopError } from '../errors.js';
import type {
  GateDecision,
  PatchProposal,
  SuiteEvalReport,
  VariantRecord,
  EvolutionIterationEvent,
} from '../schemas.js';
import { SuiteEvalReportSchema } from '../schemas.js';
import type { BenchmarkExecutor, HarnessSourceStore } from '../ports.js';
import { VariantArchive } from '../archive/variant-archive.js';
import { FrozenBenchmarkRegistry } from '../evaluation/benchmark-registry.js';
import { BenchmarkRunner } from '../evaluation/runner.js';
import { ScoreAggregator } from '../evaluation/aggregator.js';
import { PatchProposer } from '../patching/patch-proposer.js';
import { PatchApplier } from '../patching/patch-applier.js';
import { RegressionGate } from '../gate/regression-gate.js';
import { HumanApprovalGate } from '../gate/approval-gate.js';
import { ArchiveInsertionPolicy, recordDescriptor } from '../selection/insertion-policy.js';
import { makeSelector, descriptorOf, type SelectionCandidate } from '../selection/parent-selection.js';
import { StagnationDetector, planEscape, type EscapePlan } from '../selection/stagnation.js';
import { TamperEvidentLog } from '../audit/tamper-log.js';
import { EvolutionBudget, type BudgetSnapshot } from './budget.js';
import { CheckpointStore, makeCheckpoint } from './checkpoint.js';
import { ParallelEvaluator } from './parallel.js';
import type { L4Config } from '../config.js';

export interface EvolutionLoopDeps {
  config: L4Config;
  archive: VariantArchive;
  registry: FrozenBenchmarkRegistry;
  executor: BenchmarkExecutor;
  proposer: PatchProposer;
  applier: PatchApplier;
  aggregator: ScoreAggregator;
  regressionGate: RegressionGate;
  /** Optional: absent → high-risk patches are auto-rejected (fail-closed). */
  approvalGate?: HumanApprovalGate;
  insertionPolicy: ArchiveInsertionPolicy;
  tamperLog: TamperEvidentLog;
  checkpoints?: CheckpointStore;
  bus?: EventBus;
  now?: () => number;
  /** Build an isolated working copy of the harness preloaded with `files`. */
  sourceForker: (files: Record<string, string>) => Promise<HarnessSourceStore>;
}

export type IterationOutcome =
  | 'accepted'
  | 'rejected'
  | 'no-proposal'
  | 'error'
  | 'budget-exhausted'
  | 'stagnation-escape';

export interface IterationResult {
  runId: string;
  iteration: number;
  outcome: IterationOutcome;
  parentVariantId: string;
  childVariantId?: string;
  detail: string;
  gates?: GateDecision[];
  proposalTokens?: number;
  evaluationTokens?: number;
  escapePlan?: EscapePlan;
}

export interface RunSummary {
  runId: string;
  iterations: IterationResult[];
  championId: string | null;
  budget: BudgetSnapshot;
  stoppedBecause: 'max-iterations' | 'budget-exhausted' | 'aborted' | 'fatal-error';
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Parallel patch proposals evaluated per iteration (DGM candidate pool). */
  proposalsPerIteration?: number;
  /** Resume from this checkpoint instead of starting fresh. */
  resumeFrom?: { championId: string; budget: BudgetSnapshot; iteration: number };
}

interface SelectionStats {
  pulls: number;
  childScores: number[];
}

/**
 * The loop. One instance per run; state (selection stats, evaluation cache,
 * stagnation detector) lives in-memory and is checkpointed on demand.
 */
export class EvolutionLoop {
  private readonly deps: EvolutionLoopDeps;
  private readonly cfg: L4Config;
  private readonly budget: EvolutionBudget;
  private readonly stagnation: StagnationDetector;
  private readonly selector;
  private readonly selectionStats = new Map<string, SelectionStats>();
  private readonly evalCache = new Map<string, SuiteEvalReport[]>();
  private readonly recentDescriptors: string[] = [];
  private iteration = 0;
  private runId: string;
  private championId: string | null = null;

  constructor(deps: EvolutionLoopDeps, runId = `run-${Date.now()}`) {
    this.deps = deps;
    this.cfg = deps.config;
    this.runId = runId;
    this.budget = new EvolutionBudget({
      maxTotalTokens: this.cfg.evolution.maxTotalTokens,
      maxCostCents: this.cfg.evolution.maxCostCents,
      maxIterations: this.cfg.evolution.maxIterations,
    });
    this.stagnation = new StagnationDetector(this.cfg.evolution.stagnationWindow);
    this.selector = makeSelector(this.cfg.parentSelection, this.cfg.ucbExploration);
  }

  /** Budget view (dashboards + tests). */
  get budgetView(): EvolutionBudget {
    return this.budget;
  }

  /** Inject the champion after registering the root variant. */
  async bootstrapChampion(): Promise<VariantRecord> {
    const champion = await this.deps.archive.champion();
    if (!champion) throw new EvolutionLoopError('no champion: register a root variant first');
    this.championId = champion.id;
    return champion;
  }

  /**
   * Resume from a checkpoint: restore budget + iteration counter and re-point
   * the champion. Selection stats restart empty (UCB re-explores), which is
   * safe: the archive is the source of truth, not the in-memory state.
   */
  async resumeFrom(runId: string, checkpoint: { championId: string; budget: BudgetSnapshot; iteration: number }): Promise<void> {
    this.runId = runId;
    this.budget.restore(checkpoint.budget);
    this.iteration = checkpoint.iteration;
    const champion = await this.deps.archive.get(checkpoint.championId);
    if (!champion) throw new EvolutionLoopError('checkpoint champion missing from archive', { championId: checkpoint.championId });
    this.championId = champion.id;
  }

  /**
   * One full cycle: select parent → propose patch → approval gate → apply →
   * evaluate → regression gate → insertion policy → archive. Never throws
   * for domain outcomes (rejections are results); rethrows only on abort.
   */
  async iterate(signal?: AbortSignal): Promise<IterationResult> {
    const throwIfAborted = () => {
      if (signal?.aborted) throw new CancelledError('evolution loop aborted');
    };
    throwIfAborted();
    this.iteration++;
    const iterationNo = this.iteration;
    const parent = await this.requireChampion();
    let escapePlan: EscapePlan | undefined;

    try {
      // 0. Budget gate: an iteration we cannot afford never starts.
      if (!this.budget.canAfford({ iterations: 1 })) {
        await this.checkpoint('budget-exhausted', []);
        return this.finish({
          outcome: 'budget-exhausted',
          parentVariantId: parent.id,
          detail: `budget exhausted: ${this.budget.exhaustionReason}`,
        });
      }

      // 1. Stagnation check → escape plan (DGM branching from ancestors).
      const stagnationState = this.stagnation.assess();
      let parentId = parent.id;
      if (stagnationState.stagnant) {
        const ancestry = await this.deps.archive.ancestry(parent.id);
        escapePlan = planEscape({
          ancestry: ancestry.map((r) => ({
            id: r.id,
            generation: r.generation,
            compositeScore: r.compositeScore,
            status: r.status,
          })),
          currentBestScore: parent.compositeScore,
          options: { escapeAncestorDepth: this.cfg.evolution.escapeAncestorDepth },
        });
        this.emit('l4.evolution.stagnation', { runId: this.runId, iteration: iterationNo, plan: escapePlan });
        if (escapePlan.branchFromId) {
          parentId = escapePlan.branchFromId;
        }
      }

      // 2. Parent selection (strategy per config; escape may force novelty).
      const selector = escapePlan?.forceNovelty
        ? makeSelector('novelty', this.cfg.ucbExploration)
        : this.selector;
      const candidates = await this.selectionCandidates();
      const chosen = selector.select({ candidates, recentDescriptors: this.recentDescriptors });
      const parentRecord = await this.deps.archive.require(chosen.record.id);
      parentId = escapePlan?.branchFromId ?? chosen.record.id;
      const effectiveParent = parentId === chosen.record.id ? parentRecord : await this.deps.archive.require(parentId);
      this.statsFor(parentId).pulls++;
      this.recentDescriptors.push(descriptorOf(effectiveParent));
      if (this.recentDescriptors.length > 20) this.recentDescriptors.shift();

      this.budget.charge({ iterations: 1 });
      // 3. Fork the parent's materialized tree into an isolated copy.
      throwIfAborted();
      const parentFiles = await this.deps.archive.materialize(effectiveParent.id);
      const work = await this.deps.sourceForker(parentFiles);

      // 4. Propose a patch (ModelClient port). Charge tokens immediately.
      const proposalResult = await this.deps.proposer.propose({
        baseVariantId: effectiveParent.id,
        sources: work,
        options: {
          signal,
          temperature: 0.7 + (escapePlan?.extraTemperature ?? 0),
          feedback: {
            suiteScores: effectiveParent.scores.map((s) => ({
              benchmarkId: s.benchmarkId,
              score: s.score,
              passRate: s.passRate,
            })),
            weaknesses: [],
            previousFailedPatchIds: this.recentRejectedPatchIds(),
          },
        },
      });
      if (!(await this.tryCharge({ tokens: proposalResult.tokensUsed }))) {
        return this.finish({
          outcome: 'budget-exhausted',
          parentVariantId: effectiveParent.id,
          detail: `token budget exhausted after proposal (${proposalResult.tokensUsed} tokens needed)`,
          proposalTokens: proposalResult.tokensUsed,
          escapePlan,
        });
      }
      if (!proposalResult.proposal) {
        await this.deps.tamperLog.append({
          kind: 'patch-rejected',
          traceId: `${this.runId}-it${iterationNo}`,
          payload: {
            reason: proposalResult.failureReason ?? 'unknown',
            detail: (proposalResult.failureDetail ?? '').slice(0, 500),
            parentVariantId: effectiveParent.id,
          },
        });
        this.stagnation.record({ iteration: iterationNo, accepted: false, compositeScore: effectiveParent.compositeScore, variantId: effectiveParent.id });
        return this.finish({
          outcome: 'no-proposal',
          parentVariantId: effectiveParent.id,
          detail: `proposer failed: ${proposalResult.failureReason} — ${(proposalResult.failureDetail ?? '').slice(0, 300)}`,
          proposalTokens: proposalResult.tokensUsed,
          escapePlan,
        });
      }
      const proposal: PatchProposal = proposalResult.proposal;

      // 5. Approval gate (HITL) for high-risk patches — fail-closed.
      const gates: GateDecision[] = [];
      const approvalGate = this.deps.approvalGate;
      const approvalRequired = approvalGate
        ? approvalGate.requiresApproval(proposal.risk)
        : riskRank(proposal.risk) >= riskRank(this.cfg.approvalGate.riskThreshold);
      if (approvalRequired && !approvalGate) {
        // No HITL channel is wired: a high-risk patch can never be accepted
        // unreviewed (the deps contract promises fail-closed, not skip).
        gates.push({
          gate: 'approval',
          variantId: `${this.runId}-it${iterationNo}`,
          passed: false,
          reason: `no approval channel wired; risk ${proposal.risk} >= threshold ${this.cfg.approvalGate.riskThreshold} auto-rejected`,
          details: { patchId: proposal.id, risk: proposal.risk },
          decidedAt: Date.now(),
        });
        await this.deps.tamperLog.append({
          kind: 'patch-rejected',
          traceId: `${this.runId}-it${iterationNo}`,
          payload: { reason: 'approval-unavailable', patchId: proposal.id, risk: proposal.risk },
        });
        this.stagnation.record({ iteration: iterationNo, accepted: false, compositeScore: effectiveParent.compositeScore, variantId: effectiveParent.id });
        return this.finish({
          outcome: 'rejected',
          parentVariantId: effectiveParent.id,
          detail: `high-risk patch (${proposal.risk}) rejected: no approval channel is wired (fail-closed)`,
          gates,
          proposalTokens: proposalResult.tokensUsed,
          escapePlan,
        });
      }
      if (approvalRequired && approvalGate) {
        try {
          const decision = await approvalGate.enforce({
            traceId: `${this.runId}-it${iterationNo}`,
            variantId: `${this.runId}-it${iterationNo}`,
            patchId: proposal.id,
            kind: proposal.kind,
            risk: proposal.risk,
            riskScore: 0,
            files: proposal.files,
            addedLines: 0,
            removedLines: 0,
            rationale: proposal.rationale,
            signal,
          });
          gates.push(decision);
          await this.deps.tamperLog.append({
            kind: 'approval-resolved',
            traceId: `${this.runId}-it${iterationNo}`,
            payload: { approvalId: decision.approvalId ?? '', patchId: proposal.id, passed: decision.passed },
          });
        } catch (e) {
          if (e instanceof ApprovalRequiredError) {
            const rejection = HumanApprovalGate.rejectionFrom(e, `${this.runId}-it${iterationNo}`);
            gates.push(rejection);
            await this.deps.tamperLog.append({
              kind: 'patch-rejected',
              traceId: `${this.runId}-it${iterationNo}`,
              payload: { reason: 'approval-not-granted', patchId: proposal.id, state: e.state },
            });
            this.stagnation.record({ iteration: iterationNo, accepted: false, compositeScore: effectiveParent.compositeScore, variantId: effectiveParent.id });
            return this.finish({
              outcome: 'rejected',
              parentVariantId: effectiveParent.id,
              detail: rejection.reason,
              gates,
              proposalTokens: proposalResult.tokensUsed,
              escapePlan,
            });
          }
          throw e;
        }
      }

      // 6. Apply the patch (validated + dry-run already done by proposer's
      //    applier; applying re-validates then mutates the working copy).
      const applied = await this.deps.applier.apply(proposal.diff, work);
      // Proposal tokens were already charged right after propose().
      await this.deps.tamperLog.append({
        kind: 'patch-applied',
        traceId: `${this.runId}-it${iterationNo}`,
        payload: {
          patchId: proposal.id,
          files: applied.files.join(','),
          risk: applied.risk,
          parentVariantId: effectiveParent.id,
        },
      });

      // 7. Evaluate the child against every gate-enabled suite.
      throwIfAborted();
      const childId = `${this.runId}-v${iterationNo}`;
      const runnerOptions = {
        seed: this.cfg.evaluation.seed + iterationNo,
        confidenceLevel: this.cfg.evaluation.confidenceLevel,
        perTaskTimeoutMs: this.cfg.evaluation.perTaskTimeoutMs,
        maxTokensPerTask: this.cfg.evaluation.maxTokensPerTask,
        signal,
      };
      const childReports = await this.evaluateVariant(childId, work, runnerOptions);
      const evaluationTokens = childReports.reduce(
        (a, r) => a + Math.round(r.stats.meanTokens * r.stats.n),
        0,
      );
      if (!(await this.tryCharge({ tokens: evaluationTokens }))) {
        return this.finish({
          outcome: 'budget-exhausted',
          parentVariantId: effectiveParent.id,
          detail: `token budget exhausted after evaluation (${evaluationTokens} tokens needed)`,
          proposalTokens: proposal.tokensUsed,
          evaluationTokens,
          escapePlan,
        });
      }
      this.evalCache.set(childId, childReports);

      // 8. Regression gate (iron rule #3) — automatic REJECT.
      const parentReports = await this.parentReports(effectiveParent);
      const comparison = this.deps.aggregator.compare({
        variantId: childId,
        parentId: effectiveParent.id,
        childReports,
        parentReports,
      });
      const regressionDecision = this.deps.regressionGate.evaluate({
        variantId: childId,
        comparison,
        parentUnevaluated: parentReports.length === 0,
      });
      gates.push(regressionDecision);
      await this.deps.tamperLog.append({
        kind: 'gate-decision',
        traceId: `${this.runId}-it${iterationNo}`,
        payload: {
          gate: 'regression',
          passed: regressionDecision.passed,
          variantId: childId,
          reason: regressionDecision.reason.slice(0, 500),
        },
      });
      if (!regressionDecision.passed) {
        await this.archiveChild(childId, effectiveParent, proposal, await this.snapshotStore(work), childReports, 'rejected', regressionDecision.reason);
        this.stagnation.record({ iteration: iterationNo, accepted: false, compositeScore: comparison.childComposite, variantId: childId });
        return this.finish({
          outcome: 'rejected',
          parentVariantId: effectiveParent.id,
          childVariantId: childId,
          detail: regressionDecision.reason,
          gates,
          proposalTokens: proposal.tokensUsed,
          evaluationTokens,
          escapePlan,
        });
      }

      // 9. Archive insertion policy (novelty or improvement required).
      // Child descriptor uses the same space as recordDescriptor(record) so
      // novelty comparisons are consistent across archive members.
      const childDescriptor = recordDescriptor({
        ...effectiveParent,
        name: `${effectiveParent.name}+${proposal.kind}`,
        metadata: {
          risk: proposal.risk,
          patchFiles: String(proposal.files.length),
          runId: this.runId,
        },
      });
      const existing = await this.deps.archive.query({ limit: 10_000 });
      const insertion = this.deps.insertionPolicy.evaluate({
        child: {
          id: childId,
          compositeScore: comparison.childComposite,
          descriptor: childDescriptor,
        },
        parentScore: effectiveParent.compositeScore,
        existing: existing.map((r) => ({ id: r.id, descriptor: recordDescriptor(r), compositeScore: r.compositeScore })),
      });
      const status = insertion.accepted ? 'accepted' : 'rejected';
      const record = await this.archiveChild(
        childId,
        effectiveParent,
        proposal,
        await this.snapshotStore(work),
        childReports,
        status,
        insertion.accepted ? undefined : insertion.reason,
      );

      // 10. Update loop state + champion.
      const stats = this.statsFor(effectiveParent.id);
      stats.childScores.push(comparison.childComposite);
      this.stagnation.record({
        iteration: iterationNo,
        accepted: insertion.accepted,
        compositeScore: comparison.childComposite,
        variantId: childId,
      });
      if (insertion.accepted) {
        const champion = await this.deps.archive.champion();
        this.championId = champion?.id ?? record.id;
        await this.deps.tamperLog.append({
          kind: 'variant-status',
          traceId: `${this.runId}-it${iterationNo}`,
          payload: { variantId: childId, status: 'accepted', compositeScore: record.compositeScore },
        });
      }
      await this.checkpoint('iteration-complete', []);
      return this.finish({
        outcome: insertion.accepted ? 'accepted' : 'rejected',
        parentVariantId: effectiveParent.id,
        childVariantId: childId,
        detail: insertion.accepted ? insertion.reason : insertion.reason,
        gates,
        proposalTokens: proposal.tokensUsed,
        evaluationTokens,
        escapePlan,
      });
    } catch (e) {
      if (signal?.aborted || e instanceof CancelledError) throw e;
      const err = toRsiralsError(e);
      this.emit('l4.evolution.error', { runId: this.runId, iteration: iterationNo, error: err.toJSON() });
      this.stagnation.record({ iteration: iterationNo, accepted: false, compositeScore: 0, variantId: 'error' });
      return this.finish({
        outcome: 'error',
        parentVariantId: (await this.getChampionId()) ?? 'root',
        detail: `${err.code}: ${err.message}`.slice(0, 2000),
      });
    }
  }

  /**
   * Run to completion: iterate until max iterations, budget exhaustion or
   * abort. Supports parallel candidate pools (`proposalsPerIteration > 1`):
   * k patches are proposed/applied/evaluated concurrently and the best
   * passing candidate wins the iteration.
   */
  async run(options: RunOptions = {}): Promise<RunSummary> {
    if (options.resumeFrom) {
      await this.resumeFrom(this.runId, options.resumeFrom);
    } else if (!this.championId) {
      await this.bootstrapChampion();
    }
    const k = Math.max(1, options.proposalsPerIteration ?? 1);
    const iterations: IterationResult[] = [];
    let stoppedBecause: RunSummary['stoppedBecause'] = 'max-iterations';
    try {
      while (this.iteration < this.cfg.evolution.maxIterations) {
        if (options.signal?.aborted) {
          stoppedBecause = 'aborted';
          break;
        }
        if (!this.budget.canAfford({ iterations: 1 })) {
          stoppedBecause = 'budget-exhausted';
          await this.checkpoint('budget-exhausted', []);
          break;
        }
        const result =
          k > 1
            ? await this.iterateParallel(k, options.signal)
            : await this.iterate(options.signal);
        iterations.push(result);
        if (result.outcome === 'budget-exhausted') {
          stoppedBecause = 'budget-exhausted';
          break;
        }        if (result.outcome === 'error' && !result.childVariantId) {
          // A hard failure with no evaluation state: stop fail-closed rather
          // than spinning on a broken harness — but keep the run resumable.
          stoppedBecause = 'fatal-error';
          await this.checkpoint('error', [result.detail.slice(0, 200)]);
          break;
        }
      }
      if (this.budget.exhausted && this.budget.exhaustionReason !== 'iterations' && stoppedBecause === 'max-iterations') {
        stoppedBecause = 'budget-exhausted';
      }
    } catch (e) {
      if (options.signal?.aborted || (e instanceof CancelledError)) {
        stoppedBecause = 'aborted';
      } else {
        stoppedBecause = 'fatal-error';
        await this.checkpoint('fatal', [e instanceof Error ? e.message : String(e)]);
      }
    }
    await this.deps.tamperLog.append({
      kind: 'checkpoint-saved',
      traceId: `${this.runId}-final`,
      payload: { iterations: iterations.length, stoppedBecause, championId: this.championId ?? '' },
    });
    return {
      runId: this.runId,
      iterations,
      championId: this.championId,
      budget: this.budget.snapshot(),
      stoppedBecause,
    };
  }

  /**
   * Parallel iteration: propose k candidate patches from the current
   * champion, evaluate all concurrently, then gate them best-first.
   */
  private async iterateParallel(k: number, signal?: AbortSignal): Promise<IterationResult> {
    const parent = await this.requireChampion();
    this.iteration++;
    this.budget.charge({ iterations: 1 });
    const parentFiles = await this.deps.archive.materialize(parent.id);
    const evaluator = new ParallelEvaluator(
      this.deps.registry,
      this.deps.executor,
      Math.max(1, k),
      this.deps.bus,
    );
    const candidates: Array<{ childId: string; sources: HarnessSourceStore; proposal: PatchProposal }> = [];
    const gates: GateDecision[] = [];
    for (let i = 0; i < k; i++) {
      const childId = `${this.runId}-v${this.iteration}-p${i}`;
      const work = await this.deps.sourceForker(parentFiles);
      const proposalResult = await this.deps.proposer.propose({
        baseVariantId: parent.id,
        sources: work,
        options: { signal, temperature: 0.7 + i * 0.1 },
      });
      if (!(await this.tryCharge({ tokens: proposalResult.tokensUsed }))) {
        return {
          runId: this.runId,
          iteration: this.iteration,
          outcome: 'budget-exhausted',
          parentVariantId: parent.id,
          detail: 'token budget exhausted during parallel proposals',
        };
      }
      if (!proposalResult.proposal) continue;
      const proposal = proposalResult.proposal;
      // The approval rule is identical to the sequential path: a candidate
      // above the risk threshold never proceeds unreviewed (fail-closed).
      const approvalGate = this.deps.approvalGate;
      const approvalRequired = approvalGate
        ? approvalGate.requiresApproval(proposal.risk)
        : riskRank(proposal.risk) >= riskRank(this.cfg.approvalGate.riskThreshold);
      if (approvalRequired) {
        if (!approvalGate) {
          await this.deps.tamperLog.append({
            kind: 'patch-rejected',
            traceId: `${this.runId}-it${this.iteration}-p${i}`,
            payload: { reason: 'approval-unavailable', patchId: proposal.id, risk: proposal.risk },
          });
          continue;
        }
        try {
          gates.push(
            await approvalGate.enforce({
              traceId: `${this.runId}-it${this.iteration}-p${i}`,
              variantId: childId,
              patchId: proposal.id,
              kind: proposal.kind,
              risk: proposal.risk,
              riskScore: 0,
              files: proposal.files,
              addedLines: 0,
              removedLines: 0,
              rationale: proposal.rationale,
              signal,
            }),
          );
        } catch (e) {
          if (e instanceof ApprovalRequiredError) {
            gates.push(HumanApprovalGate.rejectionFrom(e, childId));
            await this.deps.tamperLog.append({
              kind: 'patch-rejected',
              traceId: `${this.runId}-it${this.iteration}-p${i}`,
              payload: { reason: 'approval-not-granted', patchId: proposal.id, state: e.state },
            });
            continue;
          }
          throw e;
        }
      }
      await this.deps.applier.apply(proposal.diff, work);
      candidates.push({ childId, sources: work, proposal });
    }
    if (candidates.length === 0) {
      this.stagnation.record({ iteration: this.iteration, accepted: false, compositeScore: parent.compositeScore, variantId: parent.id });
      return {
        runId: this.runId,
        iteration: this.iteration,
        outcome: 'no-proposal',
        parentVariantId: parent.id,
        detail: 'no parallel candidate produced a valid patch',
      };
    }
    const runnerOptions = {
      seed: this.cfg.evaluation.seed + this.iteration,
      confidenceLevel: this.cfg.evaluation.confidenceLevel,
      perTaskTimeoutMs: this.cfg.evaluation.perTaskTimeoutMs,
      maxTokensPerTask: this.cfg.evaluation.maxTokensPerTask,
      signal,
    };
    const results = await evaluator.evaluateBatch({
      items: candidates.map((c) => ({ variantId: c.childId, sources: c.sources })),
      options: runnerOptions,
    });
    const sourcesById = new Map(candidates.map((c) => [c.childId, c.sources] as const));
    const proposalById = new Map(candidates.map((c) => [c.childId, c.proposal] as const));
    const okResults = results.filter((r) => r.ok && r.reports);
    const evaluationTokens = okResults.reduce(
      (a, r) => a + r.reports!.reduce((s, rep) => s + Math.round(rep.stats.meanTokens * rep.stats.n), 0),
      0,
    );
    if (!(await this.tryCharge({ tokens: evaluationTokens }))) {
      return {
        runId: this.runId,
        iteration: this.iteration,
        outcome: 'budget-exhausted',
        parentVariantId: parent.id,
        detail: 'token budget exhausted during parallel evaluation',
      };
    }
    // Best candidate first; the regression + insertion gates decide.
    const scored = okResults
      .map((r) => ({ r, composite: this.deps.aggregator.composite(r.reports!) }))
      .sort((a, b) => b.composite - a.composite);
    for (const { r } of scored) {
      const childReports = r.reports!;
      this.evalCache.set(r.variantId, childReports);
      const parentReports = await this.parentReports(parent);
      const comparison = this.deps.aggregator.compare({
        variantId: r.variantId,
        parentId: parent.id,
        childReports,
        parentReports,
      });
      const decision = this.deps.regressionGate.evaluate({
        variantId: r.variantId,
        comparison,
        parentUnevaluated: parentReports.length === 0,
      });
      if (decision.passed) {
        const insertion = this.deps.insertionPolicy.evaluate({
          child: { id: r.variantId, compositeScore: comparison.childComposite, descriptor: r.variantId },
          parentScore: parent.compositeScore,
          existing: (await this.deps.archive.query({ limit: 10_000 })).map((x) => ({
            id: x.id,
            descriptor: recordDescriptor(x),
            compositeScore: x.compositeScore,
          })),
        });
        const status = insertion.accepted ? 'accepted' : 'rejected';
        await this.archiveChild(r.variantId, parent, proposalById.get(r.variantId)!, await this.snapshotStore(sourcesById.get(r.variantId)!), childReports, status, insertion.accepted ? undefined : insertion.reason);
        this.stagnation.record({
          iteration: this.iteration,
          accepted: insertion.accepted,
          compositeScore: comparison.childComposite,
          variantId: r.variantId,
        });
        if (insertion.accepted) {
          const champion = await this.deps.archive.champion();
          this.championId = champion?.id ?? r.variantId;
          return {
            runId: this.runId,
            iteration: this.iteration,
            outcome: 'accepted',
            parentVariantId: parent.id,
            childVariantId: r.variantId,
            detail: insertion.reason,
            gates,
          };
        }
      }
    }
    this.stagnation.record({ iteration: this.iteration, accepted: false, compositeScore: parent.compositeScore, variantId: parent.id });
    return {
      runId: this.runId,
      iteration: this.iteration,
      outcome: 'rejected',
      parentVariantId: parent.id,
      detail: 'no parallel candidate passed the regression gate',
      gates,
    };
  }

  /* ----------------------------- internals ----------------------------- */

  private async evaluateVariant(
    variantId: string,
    sources: HarnessSourceStore,
    options: { seed: number; confidenceLevel: number; perTaskTimeoutMs: number; maxTokensPerTask: number; signal?: AbortSignal },
  ): Promise<SuiteEvalReport[]> {
    // Direct runner (single-candidate path keeps sequential determinism).
    const runner = new BenchmarkRunner(this.deps.registry, this.deps.executor, this.deps.bus);
    return runner.evaluateAll({ variantId, sources, options });
  }

  /** Suite reports for a variant: cache hit, else synthesized from record. */
  private async parentReports(parent: VariantRecord): Promise<SuiteEvalReport[]> {
    const cached = this.evalCache.get(parent.id);
    if (cached) return cached;
    return synthesizeReports(parent, this.cfg.evaluation.confidenceLevel);
  }

  private async archiveChild(
    childId: string,
    parent: VariantRecord,
    proposal: PatchProposal,
    childFiles: Record<string, string>,
    reports: SuiteEvalReport[],
    status: 'accepted' | 'rejected',
    rejectionReason?: string,
  ): Promise<VariantRecord> {
    const composite = this.deps.aggregator.composite(reports);
    const record = await this.deps.archive.insert({
      id: childId,
      name: `${parent.name}+${proposal.kind}`,
      parentId: parent.id,
      files: childFiles,
      patches: [
        {
          id: proposal.id,
          kind: proposal.kind,
          proposer: proposal.proposer,
          diff: proposal.diff,
          files: proposal.files,
          risk: proposal.risk,
          rationale: proposal.rationale,
          createdAt: proposal.createdAt,
        },
      ],
      scores: this.deps.aggregator.toBenchmarkScores(reports),
      compositeScore: composite,
      metadata: {
        risk: proposal.risk,
        patchFiles: String(proposal.files.length),
        runId: this.runId,
      },
      status,
    });
    if (status === 'rejected' && rejectionReason) {
      await this.deps.archive.setStatus(childId, 'rejected', { rejectionReason });
    } else if (status === 'accepted') {
      await this.deps.archive.setStatus(childId, 'accepted', { acceptedAt: this.deps.now?.() ?? Date.now() });
    }
    await this.deps.tamperLog.append({
      kind: 'variant-inserted',
      traceId: `${this.runId}`,
      payload: {
        variantId: childId,
        parentId: parent.id,
        status,
        compositeScore: record.compositeScore,
        reason: (rejectionReason ?? 'accepted').slice(0, 500),
      },
    });
    return record;
  }

  /** Read a full working-copy tree (path -> content) for archive insertion. */
  private async snapshotStore(store: HarnessSourceStore): Promise<Record<string, string>> {
    const files: Record<string, string> = {};
    for (const path of await store.listFiles()) {
      files[path] = await store.readFile(path);
    }
    return files;
  }

  private statsFor(id: string): SelectionStats {
    let s = this.selectionStats.get(id);
    if (!s) {
      s = { pulls: 0, childScores: [] };
      this.selectionStats.set(id, s);
    }
    return s;
  }

  private recentRejectedPatchIds(): string[] {
    return this.deps.tamperLog
      .byKind('patch-rejected')
      .slice(-10)
      .map((e) => String(e.payload.patchId ?? ''))
      .filter((id) => id.length > 0);
  }

  /** Candidates for parent selection: accepted variants + stats. */
  private async selectionCandidates(): Promise<SelectionCandidate[]> {
    const accepted = await this.deps.archive.query({ status: 'accepted', limit: 10_000 });
    if (accepted.length === 0) {
      const root = await this.deps.archive.require('root');
      return [{ record: root, pulls: this.statsFor(root.id).pulls, meanChildScore: 0 }];
    }
    return accepted.map((r) => {
      const s = this.statsFor(r.id);
      return {
        record: r,
        pulls: s.pulls,
        meanChildScore: s.childScores.length > 0 ? s.childScores.reduce((a, x) => a + x, 0) / s.childScores.length : r.compositeScore,
      };
    });
  }

  /** Guarded charge: returns false (after checkpointing) instead of throwing. */
  private async tryCharge(charge: { tokens?: number; costCents?: number }): Promise<boolean> {
    if (!this.budget.canAfford(charge)) {
      await this.checkpoint('budget-exhausted', [JSON.stringify(charge)]);
      this.emit('l4.evolution.budget', { runId: this.runId, snapshot: this.budget.snapshot(), rejected: charge });
      return false;
    }
    this.budget.charge(charge);
    return true;
  }

  private async requireChampion(): Promise<VariantRecord> {
    if (!this.championId) await this.bootstrapChampion();
    return this.deps.archive.require(this.championId!);
  }

  private async getChampionId(): Promise<string | null> {
    if (!this.championId) {
      const c = await this.deps.archive.champion();
      this.championId = c?.id ?? null;
    }
    return this.championId;
  }

  private finish(partial: Omit<IterationResult, 'runId' | 'iteration'>): IterationResult {
    const result: IterationResult = { runId: this.runId, iteration: this.iteration, ...partial };
    const payload: EvolutionIterationEvent = {
      runId: this.runId,
      iteration: this.iteration,
      parentVariantId: result.parentVariantId,
      ...(result.childVariantId ? { childVariantId: result.childVariantId } : {}),
      outcome: result.outcome === 'no-proposal' ? 'rejected' : result.outcome,
      detail: result.detail.slice(0, 2000),
    };
    this.emit('l4.evolution.iteration', payload);
    return result;
  }

  private emit(topic: string, payload: Record<string, unknown>): void {
    this.deps.bus?.publish(topic, payload, {
      skipValidation: true,
      meta: { source: 'l4.evolution', traceId: `${this.runId}-it${this.iteration}` },
    });
  }

  /** Persist a checkpoint (best effort; failures logged not thrown). */
  private async checkpoint(reason: string, notes: string[]): Promise<void> {
    if (!this.deps.checkpoints) return;
    try {
      await this.deps.checkpoints.save(
        makeCheckpoint({
          runId: this.runId,
          iteration: this.iteration,
          completedIterations: this.iteration,
          budget: this.budget.snapshot(),
          championId: this.championId ?? 'root',
          inFlight: notes,
          rngState: `${reason}`,
        }),
      );
    } catch {
      // checkpoint failure must never kill the run; the tamper log notes it
      await this.deps.tamperLog
        .append({
          kind: 'checkpoint-saved',
          traceId: `${this.runId}-it${this.iteration}`,
          payload: { reason: `${reason}-failed`, championId: this.championId ?? '' },
        })
        .catch(() => undefined);
    }
  }
}

/**
 * Synthesize minimal SuiteEvalReports from a variant record's stored scores.
 * Used when the in-memory evaluation cache is cold (resume) — comparisons
 * against the parent use the recorded suite scores; per-task granularity is
 * intentionally lost (documented: cached reports win when available).
 */
export function synthesizeReports(record: VariantRecord, confidenceLevel: number): SuiteEvalReport[] {
  return record.scores.map((s, i) =>
    SuiteEvalReportSchema.parse({
      benchmarkId: s.benchmarkId,
      suiteHash: s.suiteHash,
      variantId: record.id,
      seed: 0,
      outcomes: [
        {
          taskId: `synthetic/${s.benchmarkId}/${i}`,
          success: s.score >= 0.5,
          score: s.score,
          durationMs: 0,
          tokensUsed: 0,
          warnings: [],
        },
      ],
      stats: {
        passRate: s.passRate,
        meanScore: s.score,
        passRateLowerBound: s.score,
        meanTokens: 0,
        totalDurationMs: 0,
        confidenceLevel,
        n: 1,
      },
      evaluatedAt: s.evaluatedAt,
    }),
  );
}

/** Ordering for risk levels (higher = riskier). */
function riskRank(risk: 'low' | 'medium' | 'high' | 'critical'): number {
  return { low: 0, medium: 1, high: 2, critical: 3 }[risk];
}
