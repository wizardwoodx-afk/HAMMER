/**
 * Topic catalog + Zod schemas for every event that flows through the
 * RSIRALS EventBus. Events are the backbone of the 4-layer loop (SAGE
 * arXiv:2512.17102): each layer publishes structured events that the next
 * layer consumes.
 */
import { z } from 'zod';

/** Schema for a topic registration: topic pattern -> payload schema. */
export interface TopicDefinition {
  /** Topic pattern, supports '*' single-level and '**' multi-level wildcards. */
  pattern: string;
  /** Zod schema validating the payload of every publish to this topic. */
  schema: z.ZodType<unknown>;
  /** Human description. */
  description?: string;
}

/* --------------------------- shared payload fragments --------------------------- */

export const EventMetaSchema = z.object({
  /** Trace id propagated across the whole improvement loop. */
  traceId: z.string().min(1),
  /** Correlated span id (optional). */
  spanId: z.string().optional(),
  /** Emitting module, e.g. 'l2.rollout'. */
  source: z.string().min(1),
  /** Wall-clock ms since epoch. */
  timestamp: z.number().int().nonnegative(),
  /** Sequence number within the emitting module (for ordering/replay). */
  seq: z.number().int().nonnegative().optional(),
});
export type EventMeta = z.infer<typeof EventMetaSchema>;

/** Partial meta base: catalog payload schemas reference meta contextually;
 * the envelope's `meta` field itself is validated against the full EventMetaSchema. */
const BasePayload = EventMetaSchema.partial();

/* --------------------------- catalog --------------------------- */

/** All known topics with their payload schemas. */
export const TOPIC_CATALOG: Record<string, TopicDefinition> = {
  'agent.step.started': {
    pattern: 'agent.step.started',
    schema: BasePayload.extend({ episodeId: z.string(), stepIndex: z.number().int().nonnegative() }),
    description: 'A rollout step begins',
  },
  'agent.step.completed': {
    pattern: 'agent.step.completed',
    schema: BasePayload.extend({
      episodeId: z.string(),
      stepIndex: z.number().int().nonnegative(),
      toolCallId: z.string().optional(),
      outcome: z.enum(['success', 'failure', 'cancelled']),
    }),
  },
  'agent.episode.completed': {
    pattern: 'agent.episode.*.completed',
    schema: BasePayload.extend({
      episodeId: z.string(),
      layer: z.number().int().min(1).max(4),
      returnScore: z.number(),
    }),
  },
  'l1.reflection.created': {
    pattern: 'l1.reflection.created',
    schema: BasePayload.extend({ reflectionId: z.string(), trajectoryId: z.string() }),
  },
  'l1.skill.proposed': {
    pattern: 'l1.skill.proposed',
    schema: BasePayload.extend({ skillId: z.string(), name: z.string(), score: z.number() }),
  },
  'l1.skill.promoted': {
    pattern: 'l1.skill.promoted',
    schema: BasePayload.extend({ skillId: z.string(), version: z.number().int().positive() }),
  },
  'l2.rollout.finished': {
    pattern: 'l2.rollout.finished',
    schema: BasePayload.extend({
      rolloutGroupId: z.string(),
      episodeIds: z.array(z.string()),
      meanReturn: z.number(),
    }),
  },
  'l2.policy.updated': {
    pattern: 'l2.policy.updated',
    schema: BasePayload.extend({
      policyVersionId: z.string(),
      version: z.number().int().positive(),
      kl: z.number(),
    }),
  },
  'l3.distillation.job.updated': {
    pattern: 'l3.distillation.job.updated',
    schema: BasePayload.extend({
      jobId: z.string(),
      status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
      progress: z.number().min(0).max(1),
    }),
  },
  'l4.variant.evaluated': {
    pattern: 'l4.variant.evaluated',
    schema: BasePayload.extend({
      variantId: z.string(),
      benchmarkId: z.string(),
      score: z.number(),
      gatePassed: z.boolean(),
    }),
  },
  'safety.audit.appended': {
    pattern: 'safety.audit.appended',
    schema: BasePayload.extend({ auditEventId: z.string(), kind: z.string() }),
  },
  'safety.approval.requested': {
    pattern: 'safety.approval.requested',
    schema: BasePayload.extend({ approvalId: z.string(), reason: z.string() }),
  },
  'safety.approval.resolved': {
    pattern: 'safety.approval.resolved',
    schema: BasePayload.extend({
      approvalId: z.string(),
      decision: z.enum(['approved', 'rejected', 'expired']),
    }),
  },
  'system.error': {
    pattern: 'system.error',
    schema: BasePayload.extend({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean().default(false),
    }),
  },
};

/** Lookup a topic definition, tolerating wildcard consumers on exact topics. */
export function findTopicDefinition(topic: string): TopicDefinition | undefined {
  if (TOPIC_CATALOG[topic]) return TOPIC_CATALOG[topic]!;
  // try pattern match (exact topic against registered wildcard patterns)
  for (const def of Object.values(TOPIC_CATALOG)) {
    if (def.pattern !== topic && topicMatches(def.pattern, topic)) return def;
  }
  return undefined;
}

/** True if `pattern` (with '*' and '**' wildcards) matches `topic`. */
export function topicMatches(pattern: string, topic: string): boolean {
  const pSegs = pattern.split('.');
  const tSegs = topic.split('.');
  let i = 0;
  for (; i < pSegs.length; i++) {
    const p = pSegs[i]!;
    if (p === '**') return true; // matches the rest
    if (i >= tSegs.length) return false;
    if (p !== '*' && p !== tSegs[i]) return false;
  }
  return i === tSegs.length;
}
