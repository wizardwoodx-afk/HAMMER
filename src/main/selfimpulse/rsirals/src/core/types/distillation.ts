/**
 * DistillationJob types (L3): curated-trajectory distillation from teacher
 * to student model, tracked as cancellable jobs with progress reporting.
 */
import { z } from 'zod';

export const DistillationJobSchema = z.object({
  id: z.string().min(1),
  traceId: z.string().min(1),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  /** Teacher model client id. */
  teacherModelId: z.string().min(1),
  /** Student model client id (or checkpoint ref for local training). */
  studentModelId: z.string().min(1),
  /** Curated trajectory ids feeding the job (ordered). */
  trajectoryIds: z.array(z.string()).max(100_000),
  /** Progress in [0,1]; monotonic while running. */
  progress: z.number().min(0).max(1).default(0),
  /** Counts of consumed trajectories. */
  consumed: z.number().int().nonnegative().default(0),
  /** Total expected token cost estimate. */
  estimatedTokens: z.number().int().nonnegative().default(0),
  /** Actual tokens spent so far. */
  spentTokens: z.number().int().nonnegative().default(0),
  /** Output checkpoint ref on success. */
  outputCheckpointRef: z.string().optional(),
  /** Failure detail. */
  failure: z.object({
    message: z.string().max(4000),
    stage: z.enum(['curation-fetch', 'teacher-generation', 'training', 'evaluation', 'unknown']),
  }).optional(),
  /** Cancellation handle: abort signal is managed by the runner, recorded here. */
  cancelRequested: z.boolean().default(false),
  createdAt: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().optional(),
  finishedAt: z.number().int().nonnegative().optional(),
});
export type DistillationJob = z.infer<typeof DistillationJobSchema>;

/** Valid state transitions for DistillationJob.status. */
const ALLOWED_TRANSITIONS: Record<DistillationJob['status'], readonly DistillationJob['status'][]> = {
  queued: ['running', 'cancelled'],
  running: ['succeeded', 'failed', 'cancelled'],
  succeeded: [],
  failed: ['queued'], // retry path re-queues
  cancelled: ['queued'],
};

/** Throw-free transition check; returns an error message when invalid. */
export function canTransition(from: DistillationJob['status'], to: DistillationJob['status']): string | null {
  return ALLOWED_TRANSITIONS[from].includes(to) ? null : `invalid distillation job transition ${from} -> ${to}`;
}

/** Apply a transition, throwing on invalid moves. */
export function transitionJob(job: DistillationJob, to: DistillationJob['status'], now: number): DistillationJob {
  const err = canTransition(job.status, to);
  if (err) throw new Error(err);
  const next: DistillationJob = { ...job, status: to };
  if (to === 'running' && job.startedAt === undefined) next.startedAt = now;
  if (to === 'succeeded' || to === 'failed' || to === 'cancelled') next.finishedAt = now;
  return next;
}
