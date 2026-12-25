// L3 typed error hierarchy, rooted in the shared core RsiralsError
// (conventions: never throw strings; typed codes for every failure mode).

import { RsiralsError } from '../core/errors/index.js';

export { RsiralsError, ValidationError, toRsiralsError } from '../core/errors/index.js';

export class BudgetExceededError extends RsiralsError {
  constructor(context: Record<string, unknown> = {}) {
    super('Token or message budget exhausted', 'L3/BUDGET_EXCEEDED', context);
  }
}

export class AbortedError extends RsiralsError {
  constructor(context: Record<string, unknown> = {}) {
    super('Operation aborted via AbortSignal', 'L3/ABORTED', context);
  }
}

export class PipelineStageError extends RsiralsError {
  constructor(stage: string, message: string, context: Record<string, unknown> = {}) {
    super(message, 'L3/PIPELINE_STAGE', { stage, ...context });
  }
}

export class PortError extends RsiralsError {
  constructor(message: string, context: Record<string, unknown> = {}) {
    super(message, 'L3/PORT', context);
  }
}
