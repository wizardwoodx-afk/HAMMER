/**
 * Retention and privacy contracts (blueprint §16.4): per-run history
 * deletion, root revocation cascade, and log retention policy.
 */

import { z } from "zod/v3";

export const RetentionPolicySchema = z
  .object({
    keepDays: z.number().int().min(1).max(3650),
    maxRuns: z.number().int().min(1).max(100_000),
  })
  .strict();
export type RetentionPolicy = z.infer<typeof RetentionPolicySchema>;

export const DEFAULT_RETENTION: RetentionPolicy = {
  keepDays: 180,
  maxRuns: 5000,
};

export interface DeletionReport {
  readonly runId: string;
  readonly deletedEvents: number;
  readonly deletedArtifacts: number;
  readonly deletedActions: number;
  readonly deletedApprovals: number;
  readonly deletedUsageRecords: number;
  readonly at: string;
}

export interface RetentionSweepReport {
  readonly deletedRuns: readonly string[];
  readonly deletedEvents: number;
  readonly remainingRuns: number;
  readonly at: string;
}

/** What a capsule/redaction export must always exclude. */
export const ALWAYS_EXCLUDED_DATA = [
  "provider-api-keys",
  "os-credentials",
  "approval-tokens",
  "workspace-grants",
  "skill-tokens",
  "cookies",
] as const;

export type AlwaysExcludedData = (typeof ALWAYS_EXCLUDED_DATA)[number];
