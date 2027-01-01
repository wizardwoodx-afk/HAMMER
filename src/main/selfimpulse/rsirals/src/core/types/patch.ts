/**
 * Patch types: file-edit proposals produced by the agent (and L4 harness
 * edits), expressed as unified diffs with structural validation before any
 * sandbox applies them.
 */
import { z } from 'zod';

/** Patch lifecycle. */
export const PatchStatusSchema = z.enum(['draft', 'proposed', 'validated', 'applied', 'rejected', 'rolled-back']);
export type PatchStatus = z.infer<typeof PatchStatusSchema>;

export const PatchSchema = z.object({
  id: z.string().min(1),
  /** Episode/step that produced the patch. */
  traceId: z.string().min(1),
  status: PatchStatusSchema,
  /** Target file path (sandbox-root-relative). */
  filePath: z.string().min(1).max(1024),
  /** Unified diff text (parseable by core utils diff). */
  diff: z.string().max(1_048_576),
  /** Hash of the pre-image content the patch expects (conflict detection). */
  expectedContentHash: z.string().length(16),
  /** Hash after a successful application. */
  appliedContentHash: z.string().length(16).optional(),
  /** Validation outcomes recorded before application. */
  checks: z.array(z.object({
    name: z.string().min(1),
    passed: z.boolean(),
    message: z.string().optional(),
  })).default([]),
  /** Risk classification for approval routing. */
  risk: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  createdAt: z.number().int().nonnegative(),
  appliedAt: z.number().int().nonnegative().optional(),
});
export type Patch = z.infer<typeof PatchSchema>;
