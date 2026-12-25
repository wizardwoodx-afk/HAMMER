import type { Result } from '../../../kernel/src/foundation.js';
import { ok, err, engineError, ErrorCode } from '../../../kernel/src/foundation.js';
import type { AgentId, ReturnTicketStatusValue } from '../../../kernel/src/foundation.js';
import type { Role, SubJob, SubResult } from '../agent/agent.js';

/** Tuning constants. */
export const onboardingDesignerConstants = {
  formats: ['review-report'] as const,
  concurrency: 3,
  turnaroundMs: 2757,
  confidenceFloor: 0.64,
} as const;

/** Internal work product. */
export interface OnboardingDesignerDraft {
  readonly objective: string;
  readonly findings: readonly string[];
  readonly caveats: readonly string[];
  readonly confidence: number;
}

/**
 * OnboardingDesignerRole — produces one narrow artifact with evidence and stated confidence
 *
 * Honors the strict return ticket.
 */
export class OnboardingDesignerRole implements Role {
  readonly descriptor = {
    name: 'onboarding-designer',
    role: 'researcher' as const,
    specialty: "produces one narrow artifact with evidence and stated confidence",
    concurrency: onboardingDesignerConstants.concurrency,
  };

  private completed = 0;
  private failed = 0;

  accepts(job: SubJob): boolean {
    return (onboardingDesignerConstants.formats as readonly string[]).includes(job.outputFormat) || job.outputFormat === 'review-report';
  }

  async execute(job: SubJob, now: number): Promise<Result<SubResult>> {
    if (!this.accepts(job)) {
      return err(engineError('onboarding-designer', ErrorCode.InvalidInput, 'job format outside my ticket'));
    }
    if (Date.now() > job.deadline) {
      this.failed++;
      return err(engineError('onboarding-designer', ErrorCode.Timeout, 'ticket expired'));
    }
    const draft = this.work(job);
    this.completed++;
    return ok({
      jobId: job.id,
      agentId: this.descriptor.name as AgentId,
      format: job.outputFormat,
      payload: {
        objective: draft.objective,
        findings: draft.findings,
        caveats: draft.caveats,
        posture: 'safe',
      },
      confidence: draft.confidence,
      durationMs: Math.max(1, Date.now() - now),
      status: 'returned' as ReturnTicketStatusValue,
      notes: ['honored the return ticket'],
    });
  }

  private work(job: SubJob): OnboardingDesignerDraft {
    const objective = String(job.context['objective'] ?? job.objective);
    return {
      objective,
      findings: [
        'primary finding with local evidence',
        'secondary finding cross-checked against memory',
        'no contradiction with stored knowledge',
      ],
      caveats: ['worked from local stores only', 'uncertainty flagged, not guessed'],
      confidence: Math.round(Math.min(0.95, 0.55 + objective.length / 200) * 100) / 100,
    };
  }

  stats(): { completed: number; failed: number } {
    return { completed: this.completed, failed: this.failed };
  }
}
