/**
 * Feature flags: runtime toggles for experimental layers and safety modes.
 * Flags are declared statically (no dynamic registration) so the audit log
 * can always reconstruct the exact behavior of a run.
 */
import { z } from 'zod';

/** All feature flags with defaults. */
export const FeatureFlagsSchema = z.object({
  /** L1 skill library writes enabled. */
  skillLibraryWrites: z.boolean().default(true),
  /** L2 GRPO policy training enabled. */
  grpoTraining: z.boolean().default(true),
  /** L3 multi-agent distillation pipeline enabled. */
  distillation: z.boolean().default(false),
  /** L4 harness evolution (variant mutation) enabled. */
  harnessEvolution: z.boolean().default(false),
  /** Human-in-the-loop approvals for policy violations. */
  hitlApprovals: z.boolean().default(true),
  /** Auto-approve low-risk tool calls without HITL. */
  autoApproveLowRisk: z.boolean().default(false),
  /** Enable the regression gate before promotion. */
  regressionGate: z.boolean().default(true),
  /** Emit full trajectories to the experience buffer (PII risk; audit covers). */
  storeFullTrajectories: z.boolean().default(true),
  /** Sandbox: deny network access in tool execution. */
  sandboxDenyNetwork: z.boolean().default(true),
  /** Telemetry export (OTLP) enabled. */
  telemetry: z.boolean().default(false),
  /** Deterministic mode: seeds all RNGs, disables time-dependent heuristics. */
  deterministic: z.boolean().default(false),
  /** Dry-run: publish events but do not persist any state. */
  dryRun: z.boolean().default(false),
});
export type FeatureFlags = z.infer<typeof FeatureFlagsSchema>;

/** Default flags (all conservative-safe). */
export const DEFAULT_FLAGS: FeatureFlags = FeatureFlagsSchema.parse({});

/** Parse flags from a partial object, applying Zod defaults. */
export function parseFlags(input: unknown): FeatureFlags {
  return FeatureFlagsSchema.parse(input ?? {});
}
