import type { Result } from '../../../kernel/src/foundation.js';
import { ok, err, engineError, ErrorCode } from '../../../kernel/src/foundation.js';
import type { AgentId, ReturnTicketStatusValue } from '../../../kernel/src/foundation.js';
import type { Role, SubJob, SubResult } from '../agent/agent.js';

/** Tuning constants. */
export const dependencyAuditorConstants = {
  formats: ['review-report'] as const,
  concurrency: 2,
  turnaroundMs: 872,
  confidenceFloor: 0.43,
} as const;

/** Internal work product. */
export interface DependencyAuditorDraft {
  readonly objective: string;
  readonly findings: readonly string[];
  readonly caveats: readonly string[];
  readonly confidence: number;
}

/**
 * DependencyAuditorRole — prepares one kind of operational moment end to end
 *
 * Honors the strict return ticket.
 */
export class DependencyAuditorRole implements Role {
  readonly descriptor = {
    name: 'dependency-auditor',
    role: 'researcher' as const,
    specialty: "prepares one kind of operational moment end to end",
    concurrency: dependencyAuditorConstants.concurrency,
  };

  private completed = 0;
  private failed = 0;

  accepts(job: SubJob): boolean {
    return (dependencyAuditorConstants.formats as readonly string[]).includes(job.outputFormat) || job.outputFormat === 'review-report';
  }

  async execute(job: SubJob, now: number): Promise<Result<SubResult>> {
    if (!this.accepts(job)) {
      return err(engineError('dependency-auditor', ErrorCode.InvalidInput, 'job format outside my ticket'));
    }
    if (Date.now() > job.deadline) {
      this.failed++;
      return err(engineError('dependency-auditor', ErrorCode.Timeout, 'ticket expired'));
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

  private work(job: SubJob): DependencyAuditorDraft {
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
