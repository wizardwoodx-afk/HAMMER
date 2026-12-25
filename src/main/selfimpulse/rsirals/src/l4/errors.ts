/**
 * L4 typed error hierarchy (Darwin Gödel Machine harness evolution,
 * arXiv:2505.22954; ReHarness arXiv:2610.12668). Extends the core hierarchy —
 * never throw strings, every error carries structured details for audit.
 */
import { RsiralsError } from '../core/errors/index.js';

/** Variant archive invariant broken (missing parent, duplicate id, corrupt record). */
export class ArchiveError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L4_ARCHIVE_FAILURE', details, false);
  }
}

/** A referenced variant does not exist in the archive. */
export class VariantNotFoundError extends RsiralsError {
  readonly variantId: string;
  constructor(variantId: string, details: Record<string, unknown> = {}) {
    super(`variant not found: ${variantId}`, 'L4_VARIANT_NOT_FOUND', { ...details, variantId }, false);
    this.variantId = variantId;
  }
}

/** Patch proposal failed structural validation (bad diff, failed dry-run, conflicts). */
export class PatchValidationError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L4_PATCH_INVALID', details, false);
  }
}

/** Patch attempts to touch a forbidden path (src/safety/, secrets) — hard deny. */
export class PatchScopeViolationError extends RsiralsError {
  readonly violations: string[];
  constructor(violations: string[], details: Record<string, unknown> = {}) {
    super(
      `patch violates scope limits: ${violations.join('; ')}`,
      'L4_PATCH_SCOPE_VIOLATION',
      { ...details, violations },
      false,
    );
    this.violations = violations;
  }
}

/** Attempt to mutate a frozen benchmark suite — benchmarks are config-controlled only. */
export class BenchmarkFrozenError extends RsiralsError {
  readonly benchmarkId: string;
  constructor(benchmarkId: string, message?: string, details: Record<string, unknown> = {}) {
    super(message ?? `benchmark ${benchmarkId} is frozen and cannot be modified`, 'L4_BENCHMARK_FROZEN', {
      ...details,
      benchmarkId,
    }, false);
    this.benchmarkId = benchmarkId;
  }
}

/** Benchmark suite content hash does not match the frozen pin (integrity failure). */
export class BenchmarkIntegrityError extends RsiralsError {
  constructor(benchmarkId: string, expected: string, actual: string) {
    super(
      `benchmark ${benchmarkId} content hash mismatch: expected ${expected}, got ${actual}`,
      'L4_BENCHMARK_INTEGRITY',
      { benchmarkId, expected, actual },
      false,
    );
  }
}

/** Gate rejected a variant; `reason` is machine-auditable and immutable once recorded. */
export class GateRejectedError extends RsiralsError {
  readonly gate: string;
  readonly reason: string;
  constructor(gate: string, reason: string, details: Record<string, unknown> = {}) {
    super(`gate '${gate}' rejected variant: ${reason}`, 'L4_GATE_REJECTED', { ...details, gate, reason }, false);
    this.gate = gate;
    this.reason = reason;
  }
}

/** HITL approval required but not granted (pending/expired/rejected). */
export class ApprovalRequiredError extends RsiralsError {
  readonly approvalId: string;
  readonly state: string;
  constructor(approvalId: string, state: string, details: Record<string, unknown> = {}) {
    super(`approval ${approvalId} in state '${state}' does not permit promotion`, 'L4_APPROVAL_REQUIRED', {
      ...details,
      approvalId,
      state,
    }, false);
    this.approvalId = approvalId;
    this.state = state;
  }
}

/** Hash chain or signature verification failed — fail-closed tamper evidence. */
export class TamperError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L4_TAMPER_DETECTED', details, false);
  }
}

/** Blob store integrity failure (content hash mismatch on read). */
export class BlobIntegrityError extends RsiralsError {
  constructor(hash: string, expectedSize?: number, actualSize?: number) {
    super(
      `blob ${hash} failed integrity check${expectedSize !== undefined ? ` (expected ${expectedSize} bytes, got ${actualSize})` : ''}`,
      'L4_BLOB_INTEGRITY',
      { hash, expectedSize, actualSize },
      false,
    );
  }
}

/** Evolution loop invariant broken (bad checkpoint, missing phase, budget misuse). */
export class EvolutionLoopError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L4_EVOLUTION_LOOP_FAILURE', details, false);
  }
}

/** Checkpoint save/load/resume failure. */
export class CheckpointError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L4_CHECKPOINT_FAILURE', details, false);
  }
}
