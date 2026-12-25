/**
 * Trajectory type: the serialized full-path record that L2/L3 curate,
 * reward and distill from. Trajectories are the training currency of
 * RSIRALS (SAGE arXiv:2512.17102 §4).
 */
import { z } from 'zod';
import { EpisodeSchema, type Episode } from './episode.js';

/** Curation verdict assigned by L3 filters. */
export const CurationVerdictSchema = z.enum([
  'accepted',
  'rejected-low-score',
  'rejected-duplicate',
  'rejected-policy',
  'rejected-length',
  'pending',
]);
export type CurationVerdict = z.infer<typeof CurationVerdictSchema>;

/** A curated trajectory: episode + scores + provenance. */
export const TrajectorySchema = z.object({
  id: z.string().min(1),
  /** Underlying episode (embedded for self-contained storage). */
  episode: EpisodeSchema,
  /** Hash of the canonical episode content (dedup key). */
  contentHash: z.string().length(16),
  /** Final task success as 0/1 (verifier-derived). */
  success: z.boolean(),
  /** Verifier score in [0,1]. */
  verifierScore: z.number().min(0).max(1),
  /** Skill-integrated shaped score in [0,1] (SAGE Eq.1 output). */
  shapedScore: z.number().min(0).max(1),
  curation: z.object({
    verdict: CurationVerdictSchema,
    /** Similarity of nearest kept trajectory (dedup evidence). */
    nearestSimilarity: z.number().min(0).max(1).optional(),
    /** Distinct tasks this trajectory is representative of. */
    representativeFor: z.array(z.string()).default([]),
    reviewedAt: z.number().int().nonnegative().optional(),
  }),
  /** Skills that were retrieved/used during the episode. */
  skillIds: z.array(z.string()).max(64).default([]),
  /** Byte size when serialized (curation budgeting). */
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
});
export type Trajectory = z.infer<typeof TrajectorySchema>;

/** Extract trajectory from a finalized episode. */
export function makeTrajectory(input: {
  id: string;
  episode: Episode;
  contentHash: string;
  success: boolean;
  verifierScore: number;
  shapedScore: number;
  sizeBytes: number;
  createdAt: number;
  skillIds?: string[];
}): Trajectory {
  return TrajectorySchema.parse({
    id: input.id,
    episode: input.episode,
    contentHash: input.contentHash,
    success: input.success,
    verifierScore: input.verifierScore,
    shapedScore: input.shapedScore,
    curation: { verdict: 'pending', representativeFor: [] },
    skillIds: input.skillIds ?? [],
    sizeBytes: input.sizeBytes,
    createdAt: input.createdAt,
  });
}

/** Cosine-free Jaccard similarity over step signatures (cheap dedup signal). */
export function stepSignatureSimilarity(a: Trajectory, b: Trajectory): number {
  const sigA = new Set(a.episode.steps.map((s) => `${s.modelId}:${s.toolCalls.map((t) => t.name).join(',')}`));
  const sigB = new Set(b.episode.steps.map((s) => `${s.modelId}:${s.toolCalls.map((t) => t.name).join(',')}`));
  if (sigA.size === 0 && sigB.size === 0) return 1;
  let inter = 0;
  for (const s of sigA) if (sigB.has(s)) inter++;
  const union = new Set([...sigA, ...sigB]).size;
  return union === 0 ? 0 : inter / union;
}
