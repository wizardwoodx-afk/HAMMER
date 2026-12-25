/**
 * Application settings contracts: user-visible configuration validated at
 * the IPC boundary. Secrets are NEVER stored here — they go through the
 * secrets adapter.
 */

import { z } from "zod/v3";
import { ApprovalPolicySettingsSchema, type ApprovalPolicySettings } from "./policy.js";
import { DEFAULT_RUN_BUDGET, RunBudgetSchema, type RunBudget } from "./run.js";
import { ModelConfigSchema, type ModelConfig } from "./provider.js";
import { DEFAULT_RETENTION, RetentionPolicySchema } from "./retention.js";

export const WRITE_POLICIES = ["draft-first", "preview-approve", "strict"] as const;
export type AppWritePolicy = (typeof WRITE_POLICIES)[number];

export const AppearanceSchema = z
  .object({
    theme: z.enum(["system", "light", "dark"]).default("system"),
    reducedMotion: z.boolean().default(false),
    highContrast: z.boolean().default(false),
    fontScale: z.number().min(0.8).max(2).default(1),
  })
  .strict();
export type Appearance = z.infer<typeof AppearanceSchema>;

export const DataPolicySettingsSchema = z
  .object({
    networkFetchEnabled: z.boolean().default(false),
    networkAllowedHosts: z.array(z.string().min(1).max(300)).max(50).default([]),
    redactionLevel: z.enum(["none", "minimal", "standard", "strict"]).default("standard"),
    sendFileContentsToProvider: z.boolean().default(true),
    telemetryEnabled: z.boolean().default(false),
    mcpEnabled: z.boolean().default(false),
  })
  .strict();
export type DataPolicySettings = z.infer<typeof DataPolicySettingsSchema>;

export const AutomationSettingsSchema = z
  .object({
    defaultBudget: RunBudgetSchema.default(DEFAULT_RUN_BUDGET),
    approvalTtlSeconds: z.number().int().min(30).max(86_400).default(900),
    reversibleWriteMode: z.enum(["auto-run", "preview-then-run", "always-ask"]).default("preview-then-run"),
    destructiveMode: z.enum(["deny", "step-up"]).default("deny"),
    maxPlanRepairAttempts: z.number().int().min(0).max(5).default(2),
    loopThreshold: z.number().int().min(2).max(20).default(3),
  })
  .strict();
export type AutomationSettings = z.infer<typeof AutomationSettingsSchema>;

export const PrivacySettingsSchema = z
  .object({
    retention: RetentionPolicySchema.default(DEFAULT_RETENTION),
    logRetentionDays: z.number().int().min(1).max(3650).default(90),
    autoBackupIntervalHours: z.number().int().min(0).max(720).default(24),
    historyVisible: z.boolean().default(true),
  })
  .strict();
export type PrivacySettings = z.infer<typeof PrivacySettingsSchema>;

export const AppSettingsSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative().default(1),
    model: ModelConfigSchema.nullable().default(null),
    approvals: ApprovalPolicySettingsSchema.default({} as ApprovalPolicySettings),
    automation: AutomationSettingsSchema.default({} as AutomationSettings),
    dataPolicy: DataPolicySettingsSchema.default({} as DataPolicySettings),
    privacy: PrivacySettingsSchema.default({} as PrivacySettings),
    appearance: AppearanceSchema.default({} as Appearance),
    writePolicy: z.enum(WRITE_POLICIES).default("preview-approve"),
    onboardedAt: z.string().nullable().default(null),
  })
  .strict();
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const DEFAULT_SETTINGS: AppSettings = {
  schemaVersion: 1,
  model: null,
  approvals: {
    reversibleWrite: "preview-then-run",
    externalWrite: "always-ask",
    destructive: "deny",
    approvalTtlSeconds: 900,
    allowRememberRoot: true,
  },
  automation: {
    defaultBudget: DEFAULT_RUN_BUDGET,
    approvalTtlSeconds: 900,
    reversibleWriteMode: "preview-then-run",
    destructiveMode: "deny",
    maxPlanRepairAttempts: 2,
    loopThreshold: 3,
  },
  dataPolicy: {
    networkFetchEnabled: false,
    networkAllowedHosts: [],
    redactionLevel: "standard",
    sendFileContentsToProvider: true,
    telemetryEnabled: false,
    mcpEnabled: false,
  },
  privacy: {
    retention: DEFAULT_RETENTION,
    logRetentionDays: 90,
    autoBackupIntervalHours: 24,
    historyVisible: true,
  },
  appearance: {
    theme: "system",
    reducedMotion: false,
    highContrast: false,
    fontScale: 1,
  },
  writePolicy: "preview-approve",
  onboardedAt: null,
};

/** Deep-merge a partial settings patch onto defaults with schema validation. */
export function applySettingsPatch(current: AppSettings, patch: Record<string, unknown>): AppSettings {
  const merged = deepMerge(current as unknown as Record<string, unknown>, patch);
  const parsed = AppSettingsSchema.safeParse(merged);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new TypeError(`settings patch rejected at ${issue?.path.join(".") ?? "?"}: ${issue?.message ?? "invalid"}`);
  }
  return parsed.data;
}

function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const existing = out[key];
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      existing !== null &&
      typeof existing === "object" &&
      !Array.isArray(existing)
    ) {
      out[key] = deepMerge(existing as Record<string, unknown>, value as Record<string, unknown>);
      continue;
    }
    out[key] = value;
  }
  return out;
}

export type { ApprovalPolicySettings, RunBudget, ModelConfig };
export { RunBudgetSchema, ModelConfigSchema, ApprovalPolicySettingsSchema };
