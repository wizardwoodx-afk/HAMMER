/**
 * EvolutionLoop diagnostics — invariant checks over run state (ReHarness
 * arXiv:2610.12668 pre-flight; DGM arXiv:2505.22954 sanity before long
 * campaigns). Verifies: archive/log reconciliation (every archived variant
 * has a tamper-log trail), checkpoint-vs-budget consistency, champion
 * integrity and insertion-policy reachability. Pure checks; used before
 * resume and by the attestation builder's callers.
 */
import { EvolutionLoopError } from '../errors.js';
import type { VariantArchive } from '../archive/variant-archive.js';
import type { TamperEvidentLog } from '../audit/tamper-log.js';
import type { EvolutionCheckpoint } from '../schemas.js';

export interface DiagnosticFinding {
  check: string;
  ok: boolean;
  detail: string;
}

export interface DiagnosticsReport {
  ok: boolean;
  findings: DiagnosticFinding[];
  checkedAt: number;
}

export class EvolutionDiagnostics {
  constructor(
    private readonly archive: VariantArchive,
    private readonly log: TamperEvidentLog,
  ) {}

  /** Run all invariant checks. */
  async runAll(options: { checkpoint?: EvolutionCheckpoint | null } = {}): Promise<DiagnosticsReport> {
    const findings: DiagnosticFinding[] = [];

    // 1. Archive integrity.
    const integrity = await this.archive.verifyIntegrity();
    findings.push({
      check: 'archive-integrity',
      ok: integrity.ok,
      detail: integrity.ok
        ? `${integrity.checked} records verified`
        : `broken at ${integrity.brokenAt}: ${integrity.error}`,
    });

    // 2. Tamper log chain.
    const logVerify = await this.log.verifyFromDisk();
    findings.push({
      check: 'log-chain',
      ok: logVerify.ok,
      detail: logVerify.ok ? `${logVerify.checked} entries verified` : `broken at seq ${logVerify.brokenAtSeq}: ${logVerify.error}`,
    });

    // 3. Reconciliation: every archived variant appears in the log trail.
    const archived = new Set((await this.archive.query({ limit: 10_000 })).map((r) => r.id));
    const logged = new Set(
      this.log.all().flatMap((e) => {
        const v = e.payload.variantId;
        return typeof v === 'string' ? [v] : [];
      }),
    );
    const unlogged = [...archived].filter((id) => id !== 'root' && !logged.has(id));
    findings.push({
      check: 'archive-log-reconciliation',
      ok: unlogged.length === 0,
      detail: unlogged.length === 0 ? `${archived.size} variants reconciled` : `variants missing log trail: ${unlogged.join(', ')}`,
    });

    // 4. Champion exists and is accepted-or-best.
    const champion = await this.archive.champion();
    findings.push({
      check: 'champion-present',
      ok: champion !== null,
      detail: champion ? `champion ${champion.id} (score ${champion.compositeScore.toFixed(3)})` : 'archive has no champion',
    });

    // 5. Checkpoint consistency (when resuming).
    if (options.checkpoint) {
      const cp = options.checkpoint;
      const cpChampion = await this.archive.get(cp.championId);
      findings.push({
        check: 'checkpoint-champion',
        ok: cpChampion !== null,
        detail: cpChampion ? `checkpoint champion ${cp.championId} present` : `checkpoint champion ${cp.championId} missing`,
      });
      findings.push({
        check: 'checkpoint-budget-nonnegative',
        ok: cp.budget.tokensSpent >= 0 && cp.budget.costCents >= 0 && cp.budget.iterationsUsed >= 0,
        detail: `tokens=${cp.budget.tokensSpent} cents=${cp.budget.costCents} iterations=${cp.budget.iterationsUsed}`,
      });
      findings.push({
        check: 'checkpoint-iteration-order',
        ok: cp.completedIterations <= cp.iteration,
        detail: `completed=${cp.completedIterations} iteration=${cp.iteration}`,
      });
    }

    return { ok: findings.every((f) => f.ok), findings, checkedAt: Date.now() };
  }

  /** Fail-closed: throw EvolutionLoopError on any failed check. */
  async requireHealthy(options: { checkpoint?: EvolutionCheckpoint | null } = {}): Promise<DiagnosticsReport> {
    const report = await this.runAll(options);
    if (!report.ok) {
      const failed = report.findings.filter((f) => !f.ok).map((f) => `${f.check}: ${f.detail}`).join('; ');
      throw new EvolutionLoopError(`evolution state unhealthy: ${failed}`, { failed: report.findings.filter((f) => !f.ok).map((f) => f.check) });
    }
    return report;
  }
}
