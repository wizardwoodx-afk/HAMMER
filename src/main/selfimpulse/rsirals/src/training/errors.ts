/**
 * Typed error hierarchy for the training-dataset framework (src/training).
 * Follows the core error conventions (CONVENTIONS.md): every failure is a
 * RsiralsError subclass with a stable code; strings are never thrown.
 */
import { RsiralsError } from '../core/errors/index.js';

/** A content module or template violated the framework contract. */
export class TrainingModuleError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'TRAINING_MODULE_INVALID', details, false);
  }
}

/** Dataset generation failed (unreachable variant minimum, bad seed config). */
export class DatasetGenerationError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'DATASET_GENERATION_FAILED', details, false);
  }
}

/** A dataset record failed structural (Zod) or semantic validation. */
export class DatasetValidationError extends RsiralsError {
  /** Record id when known (drafts may not have one yet). */
  readonly recordId?: string;
  /** Machine-readable check name that failed, e.g. 'rubric-self-check'. */
  readonly check: string;

  constructor(message: string, check: string, recordId?: string, details: Record<string, unknown> = {}) {
    super(message, 'DATASET_VALIDATION_FAILED', { ...details, check, recordId }, false);
    this.recordId = recordId;
    this.check = check;
  }
}

/** The configured training dataset root is missing or not a directory. */
export class DatasetRootError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'DATASET_ROOT_UNAVAILABLE', details, false);
  }
}

/** Export artifact integrity failure (sha256 mismatch, missing file). */
export class DatasetIntegrityError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'DATASET_INTEGRITY_FAILED', details, false);
  }
}

/** Exporter configuration failure (bad split fractions, unknown format). */
export class DatasetExportError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'DATASET_EXPORT_FAILED', details, false);
  }
}
