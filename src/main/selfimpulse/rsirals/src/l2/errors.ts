/**
 * L2 typed error hierarchy. Extends the core error base; the RL layer never
 * throws strings (CONVENTIONS.md). Papers: SAGE (arXiv:2512.17102), GRPO (DeepSeekMath).
 */
import { RsiralsError } from '../core/index.js';

export class RolloutError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_ROLLOUT_FAILED', details);
  }
}

export class RolloutBudgetExceededError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_BUDGET_EXCEEDED', details, true);
  }
}

export class RolloutTimeoutError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_ROLLOUT_TIMEOUT', details, true);
  }
}

export class VerifierError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_VERIFIER_FAILED', details);
  }
}

export class VerifierConfigError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_VERIFIER_CONFIG_INVALID', details);
  }
}

export class RewardSanityError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_REWARD_SANITY_VIOLATION', details);
  }
}

export class AdvantageError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_ADVANTAGE_FAILED', details);
  }
}

export class TrainingLoopError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_TRAINING_LOOP_FAILED', details);
  }
}

export class CheckpointError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_CHECKPOINT_FAILED', details);
  }
}

export class CurriculumError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_CURRICULUM_FAILED', details);
  }
}

export class ReplayError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'L2_REPLAY_FAILED', details);
  }
}

export type L2Error =
  | RolloutError
  | RolloutBudgetExceededError
  | RolloutTimeoutError
  | VerifierError
  | VerifierConfigError
  | RewardSanityError
  | AdvantageError
  | TrainingLoopError
  | CheckpointError
  | CurriculumError
  | ReplayError;

export function isL2Error(e: unknown): boolean {
  return e instanceof RsiralsError && typeof e.code === 'string' && e.code.startsWith('L2_');
}
