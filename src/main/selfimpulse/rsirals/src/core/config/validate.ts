/**
 * Cross-field configuration validation (runs after the Zod schema, which
 * cannot express relational constraints). Catches semantically invalid but
 * structurally valid configs before the loop starts.
 */
import { ConfigError } from '../errors/index.js';
import type { RsiralsConfig } from './schema.js';
import type { FeatureFlags } from './flags.js';

export interface ValidationIssue {
  path: string;
  message: string;
}

/**
 * Validate relational invariants over a parsed config.
 * @throws ConfigError listing every violated invariant.
 */
export function validateRelations(config: RsiralsConfig, flags: FeatureFlags): void {
  const issues: ValidationIssue[] = [];

  // Reward weights must sum to ~1 (excluding the penalty)
  const w = config.l2.reward;
  const sum = w.successWeight + w.skillWeight + w.verifierWeight;
  if (Math.abs(sum - 1) > 0.05) {
    issues.push({ path: 'l2.reward', message: `success+skill+verifier weights sum to ${sum.toFixed(3)}, expected ~1.0` });
  }

  // Model ids must be unique and resolvable references must exist
  const ids = config.models.map((m) => m.id);
  if (new Set(ids).size !== ids.length) {
    issues.push({ path: 'models', message: `duplicate model client ids: ${ids.join(', ')}` });
  }
  if (!ids.includes('primary')) {
    issues.push({ path: 'models', message: "a model client with id 'primary' is required" });
  }
  if (flags.distillation) {
    const teacher = config.l3.distillation.teacherModel;
    if (!ids.includes(teacher)) {
      issues.push({ path: 'l3.distillation.teacherModel', message: `teacher model '${teacher}' is not configured` });
    }
  }

  // Curation bounds
  if (config.l3.curation.dedupSimilarity <= config.l3.curation.minPercentile) {
    issues.push({ path: 'l3.curation', message: 'dedupSimilarity must exceed minPercentile' });
  }

  // GRPO: group size vs concurrency sanity
  if (config.l2.rolloutGroupSize < config.l2.concurrency) {
    issues.push({ path: 'l2', message: 'rolloutGroupSize should be >= concurrency to keep workers busy' });
  }

  // Benchmark gates
  if (config.l4.benchmark.gateBenchmarks.length === 0) {
    issues.push({ path: 'l4.benchmark.gateBenchmarks', message: 'at least one benchmark is required when the regression gate is enabled' });
  }
  if (config.l4.archive.parentPoolFraction <= 0 || config.l4.archive.parentPoolFraction >= 1) {
    issues.push({ path: 'l4.archive.parentPoolFraction', message: 'parentPoolFraction must be in (0,1)' });
  }

  // Skill library
  if (config.l1.skillLibrary.retrievalTopK > config.l1.skillLibrary.maxEntries) {
    issues.push({ path: 'l1.skillLibrary', message: 'retrievalTopK cannot exceed maxEntries' });
  }

  // Safety: approvals only make sense with HITL enabled
  if (!flags.hitlApprovals && config.safety.approvals.requireApprovalFor.length > 0) {
    issues.push({ path: 'safety.approvals', message: 'requireApprovalFor is set but the hitlApprovals flag is disabled' });
  }

  if (issues.length > 0) {
    throw new ConfigError(
      `config relational validation failed: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      { issues },
    );
  }
}

/** Non-throwing variant returning the issue list (used by `doctor` CLI). */
export function checkRelations(config: RsiralsConfig, flags: FeatureFlags): ValidationIssue[] {
  try {
    validateRelations(config, flags);
    return [];
  } catch (e) {
    if (e instanceof ConfigError && Array.isArray(e.details.issues)) {
      return e.details.issues as ValidationIssue[];
    }
    return [{ path: '(unknown)', message: e instanceof Error ? e.message : String(e) }];
  }
}
