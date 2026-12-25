/**
 * Patch applier: validates a unified diff against the scope guard, dry-runs
 * the application against the current tree, checks for conflicts via content
 * hashing, and produces the mutated file set. Nothing is written to the live
 * agent tree — appliers operate on forked HarnessSourceStore working copies.
 *
 * DGM (arXiv:2505.22954): code patches are applied in a sandboxed copy and
 * only promoted after benchmark evaluation; ReHarness adds the approval gate.
 */
import { applyDiff, groupChunksByFile, isPureAddition } from './diff-util.js';
import { sha256Short } from '../../core/utils/crypto.js';
import { PatchValidationError } from '../errors.js';
import { PatchScopeGuard, inferPatchKind, scorePatchRisk, type ScopeLimits } from './scope-guard.js';
import type { HarnessSourceStore } from '../ports.js';
import type { PatchKind } from '../schemas.js';

export interface PatchLimits extends ScopeLimits {
  /** Risk weights for classification (from frozen config). */
  riskWeights: { code: number; prompt: number; 'tool-config': number; workflow: number; nearSafetyDirBonus: number; largeDiffBonus: number };
}

export interface AppliedPatch {
  files: string[];
  kind: PatchKind;
  risk: 'low' | 'medium' | 'high' | 'critical';
  riskScore: number;
  addedLines: number;
  removedLines: number;
  /** Base tree hash the patch was applied against (conflict detection key). */
  baseTreeHash: string;
  /** Per-file applied content hashes after application. */
  appliedContentHashes: Record<string, string>;
  checks: Array<{ name: string; passed: boolean; message?: string }>;
}

export interface ValidateOnlyResult {
  ok: boolean;
  checks: Array<{ name: string; passed: boolean; message?: string }>;
  files: string[];
  kind: PatchKind;
  risk: 'low' | 'medium' | 'high' | 'critical';
  riskScore: number;
  addedLines: number;
  removedLines: number;
}

/**
 * Applies validated patches to forked source stores. One instance per run;
 * limits come from frozen L4 config.
 */
export class PatchApplier {
  private readonly guard: PatchScopeGuard;
  private readonly weights: PatchLimits['riskWeights'];

  constructor(limits: PatchLimits) {
    this.guard = new PatchScopeGuard(limits);
    this.weights = limits.riskWeights;
  }

  /** Validate only (no tree mutation): parse + scope + dry-run feasibility. */
  async validate(diffText: string, sources: HarnessSourceStore): Promise<ValidateOnlyResult> {
    const checks: Array<{ name: string; passed: boolean; message?: string }> = [];
    let scope: ReturnType<PatchScopeGuard['check']>;
    try {
      scope = this.guard.check(diffText);
      checks.push({ name: 'scope-guard', passed: true });
      checks.push({ name: 'diff-parse', passed: true, message: `${scope.parsed?.hunks.length ?? 0} hunks` });
    } catch (e) {
      checks.push({
        name: 'scope-guard',
        passed: false,
        message: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
    // Dry-run: apply every per-file chunk to the in-memory tree copy.
    const dryRunErrors: string[] = [];
    const perFile = groupChunksByFile(scope.chunks);
    for (const [file, fileChunks] of perFile) {
      let base: string;
      const pureAddition = fileChunks.every(isPureAddition);
      try {
        base = await sources.readFile(file);
      } catch {
        if (pureAddition) continue;
        dryRunErrors.push(`${file}: base file missing`);
        continue;
      }
      let current = base;
      for (const chunk of fileChunks) {
        try {
          current = applyDiff(current, chunk.diff);
        } catch (e) {
          dryRunErrors.push(`${file}: ${e instanceof Error ? e.message : String(e)}`);
          break;
        }
      }
    }
    if (dryRunErrors.length > 0) {
      checks.push({ name: 'dry-run', passed: false, message: dryRunErrors.join('; ') });
      throw new PatchValidationError('patch failed dry-run application', { dryRunErrors });
    }
    checks.push({ name: 'dry-run', passed: true });
    const risk = scorePatchRisk({
      kind: inferPatchKind(scope.files),
      files: scope.files,
      addedLines: scope.addedLines,
      removedLines: scope.removedLines,
      weights: this.weights,
    });
    checks.push({ name: 'risk-classification', passed: true, message: `${risk.risk} (${risk.score})` });
    return {
      ok: true,
      checks,
      files: scope.files,
      kind: inferPatchKind(scope.files),
      risk: risk.risk,
      riskScore: risk.score,
      addedLines: scope.addedLines,
      removedLines: scope.removedLines,
    };
  }

  /**
   * Validate + apply the diff to the working copy, returning the applied
   * artifact. The tree hash BEFORE application is recorded so the archive
   * can detect conflicting patch sequences.
   */
  async apply(diffText: string, sources: HarnessSourceStore): Promise<AppliedPatch> {
    const validation = await this.validate(diffText, sources);
    const scope = this.guard.check(diffText);
    const baseTreeHash = await sources.treeHash();
    const perFile = groupChunksByFile(scope.chunks);
    const appliedContentHashes: Record<string, string> = {};
    for (const [file, fileChunks] of perFile) {
      let content = '';
      try {
        content = await sources.readFile(file);
      } catch {
        content = '';
      }
      for (const chunk of fileChunks) {
        content = applyDiff(content, chunk.diff);
      }
      await sources.writeFile(file, content);
      appliedContentHashes[file] = sha256Short(content);
    }
    return {
      files: validation.files,
      kind: validation.kind,
      risk: validation.risk,
      riskScore: validation.riskScore,
      addedLines: validation.addedLines,
      removedLines: validation.removedLines,
      baseTreeHash,
      appliedContentHashes,
      checks: validation.checks,
    };
  }

  /** Exposed for the gate module's risk routing. */
  classify(files: readonly string[], addedLines: number, removedLines: number, kind?: PatchKind) {
    return scorePatchRisk({
      kind: kind ?? inferPatchKind(files),
      files,
      addedLines,
      removedLines,
      weights: this.weights,
    });
  }
}
