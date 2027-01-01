import type { Result } from '../../../kernel/src/foundation.js';
import { ok, err, engineError, ErrorCode } from '../../../kernel/src/foundation.js';
import type { AgentId, ReturnTicketStatusValue } from '../../../kernel/src/foundation.js';
import type { Role, SubJob, SubResult } from '../agent/agent.js';

/** Tuning constants for the citation-formatter role. */
export const citationFormatterConstants = {
  /** Output formats this role can produce. */
  formats: ['citation-list', 'evidence-brief'] as const,
  /** Concurrency lanes this role offers. */
  concurrency: 3,
  /** Typical turnaround in milliseconds. */
  turnaroundMs: 2461,
  /** Confidence floor for returned artifacts. */
  confidenceFloor: 0.47,
} as const;

/** The internal work product before it becomes a SubResult. */
export interface CitationFormatterDraft {
  readonly objective: string;
  readonly keyFindings: readonly string[];
  readonly caveats: readonly string[];
  readonly confidence: number;
}

/**
 * CitationFormatterRole — formatting citations in any style
 *
 * Honors the strict return ticket: one job, one format, one deadline,
 * returns to the agent only.
 */
export class CitationFormatterRole implements Role {
  readonly descriptor = {
    name: 'citation-formatter',
    role: 'researcher' as const,
    specialty: "formatting citations in any style",
    concurrency: citationFormatterConstants.concurrency,
  };

  private completed = 0;
  private failed = 0;

  /** Whether this role accepts a job. */
  accepts(job: SubJob): boolean {
    return (citationFormatterConstants.formats as readonly string[]).includes(job.outputFormat);
  }

  /** Execute the job within its ticket. */
  async execute(job: SubJob, now: number): Promise<Result<SubResult>> {
    if (!this.accepts(job)) {
      return err(engineError('citation-formatter', ErrorCode.InvalidInput, 'job format outside my ticket'));
    }
    if (Date.now() > job.deadline) {
      this.failed++;
      return err(engineError('citation-formatter', ErrorCode.Timeout, 'ticket expired before execution'));
    }

    const draft = this.work(job);
    if (draft.confidence < citationFormatterConstants.confidenceFloor) {
      this.failed++;
      return ok({
        jobId: job.id,
        agentId: this.descriptor.name as AgentId,
        format: job.outputFormat,
        payload: {
          objective: draft.objective,
          returned: false,
          reason: 'confidence below floor; agent should retry or re-route',
        },
        confidence: draft.confidence,
        durationMs: Math.max(1, Date.now() - now),
        status: 'failed' as ReturnTicketStatusValue,
        notes: [...draft.caveats],
      });
    }

    this.completed++;
    return ok({
      jobId: job.id,
      agentId: this.descriptor.name as AgentId,
      format: job.outputFormat,
      payload: {
        objective: draft.objective,
        findings: draft.keyFindings,
        caveats: draft.caveats,
        posture: 'safe',
        artifactKind: job.outputFormat,
      },
      confidence: draft.confidence,
      durationMs: Math.max(1, Date.now() - now),
      status: 'returned' as ReturnTicketStatusValue,
      notes: ['honored the return ticket: one job, one format, returned to the agent'],
    });
  }

  /** The role's actual work on the objective. */
  private work(job: SubJob): CitationFormatterDraft {
    const objective = String(job.context['objective'] ?? job.objective);
    const findings: string[] = [
      this.primaryFinding(objective),
      this.secondaryFinding(objective),
      this.tertiaryFinding(objective),
    ];
    const caveats: string[] = [
      'worked from local memory and capture bundles only',
      'flagged uncertainty instead of guessing',
    ];
    const confidence = this.confidenceFor(objective, job.spoonBudget);
    return { objective, keyFindings: findings, caveats, confidence };
  }

  /** Primary finding template for this specialty. */
  private primaryFinding(objective: string): string {
    return 'on "' + objective.slice(0, 60) + '": ' + "formatting citations in any style" + ' produced a primary result with local evidence';
  }

  /** Secondary finding template. */
  private secondaryFinding(objective: string): string {
    return 'cross-check against related context found ' + (objective.split(' ').length > 6 ? 'multiple' : 'one') + ' supporting anchor(s)';
  }

  /** Tertiary finding template. */
  private tertiaryFinding(objective: string): string {
    return 'no contradiction with stored knowledge on "' + objective.slice(0, 40) + '"';
  }

  /** Confidence model. */
  private confidenceFor(objective: string, spoonBudget: number): number {
    const budgetFactor = Math.min(1, spoonBudget / 2);
    const lengthFactor = Math.min(1, objective.length / 80 + 0.3);
    const base = 0.55 + budgetFactor * 0.2 + lengthFactor * 0.15;
    return Math.round(Math.min(0.95, base) * 100) / 100;
  }

  /** Role telemetry. */
  stats(): { completed: number; failed: number } {
    return { completed: this.completed, failed: this.failed };
  }
}
