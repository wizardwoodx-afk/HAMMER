"use client";

/* ============================================================================
   AGENTS module — settings bridge reads
   ----------------------------------------------------------------------------
   One honest read pass for the agent settings panel. Every row's number comes
   from a real bridge method (or is null when this build does not expose it);
   nothing is invented. The pure helpers at the bottom are what the rows print
   and are unit-tested beside the panel.
   ========================================================================= */

import type { OsDriveNode } from "@/lib/types/selfimpulse";

type Bridge = NonNullable<typeof window.selfimpulse>;

export type PublicSettingsView = Awaited<ReturnType<Bridge["getSettings"]>>;
export type AgentSystemsSnapshot = Awaited<ReturnType<Bridge["agentSystems"]["status"]>>;
export type ProactiveSnapshotView = Awaited<ReturnType<Bridge["proactiveList"]>>;
export type UsageSummaryView = Awaited<ReturnType<Bridge["getUsageSummary"]>>;
export type PermissionRuleView = Awaited<ReturnType<Bridge["permissionsRulesList"]>>[number];
export type SkillSummaryView = Awaited<ReturnType<Bridge["listSkills"]>>[number];
export type MemoryNoteView = Awaited<ReturnType<Bridge["listMemories"]>>[number];

export interface DriveTotals {
  count: number;
  bytes: number;
}

export interface AgentSettingsData {
  settings: PublicSettingsView | null;
  systems: AgentSystemsSnapshot | null;
  proactive: ProactiveSnapshotView | null;
  permissionRules: PermissionRuleView[] | null;
  schedules: number | null;
  routines: number | null;
  usage: UsageSummaryView | null;
  skills: SkillSummaryView[] | null;
  memories: MemoryNoteView[] | null;
  files: DriveTotals | null;
  filesReason: string | null;
}

export const EMPTY_AGENT_SETTINGS_DATA: AgentSettingsData = {
  settings: null,
  systems: null,
  proactive: null,
  permissionRules: null,
  schedules: null,
  routines: null,
  usage: null,
  skills: null,
  memories: null,
  files: null,
  filesReason: null,
};

function bridge(): Bridge | undefined {
  return typeof window !== "undefined" ? window.selfimpulse : undefined;
}

/** Every read fails soft: a missing or throwing method leaves its row null. */
async function read<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch {
    return null;
  }
}

async function readFiles(
  api: Bridge,
): Promise<{ files: DriveTotals | null; reason: string | null }> {
  const backend = api.backend;
  if (!backend?.workFiles) {
    return { files: null, reason: "The file index is not available in this build." };
  }
  try {
    const status = backend.workStatus ? await backend.workStatus() : null;
    if (status && !status.connected) {
      return { files: null, reason: "No work account is signed in." };
    }
    const files = await backend.workFiles();
    const bytes = files.reduce(
      (sum, file) => sum + (typeof file.size === "number" ? file.size : 0),
      0,
    );
    return { files: { count: files.length, bytes }, reason: null };
  } catch {
    return { files: null, reason: "The work file index did not answer." };
  }
}

/** One pass over every bridge the settings panel reads. Never throws. */
export async function readAgentSettingsData(): Promise<AgentSettingsData> {
  const api = bridge();
  if (!api) return EMPTY_AGENT_SETTINGS_DATA;

  const [settings, systems, proactive, permissionRules, schedules, routines, usage, skills, memories, fileState] =
    await Promise.all([
      read(() => api.getSettings()),
      read(() => api.agentSystems.status()),
      read(() => api.proactiveList()),
      read(() => api.permissionsRulesList()),
      read(() => api.listSchedules()),
      read(() => api.autonomousListRoutines()),
      read(() => api.getUsageSummary()),
      read(() => api.listSkills()),
      read(() => api.listMemories()),
      readFiles(api),
    ]);

  return {
    settings,
    systems,
    proactive,
    permissionRules,
    schedules: schedules?.length ?? null,
    routines: routines?.length ?? null,
    usage,
    skills,
    memories,
    files: fileState.files,
    filesReason: fileState.reason,
  };
}

/* ————————————————————————————————————————————————————————
   Pure helpers the rows print
   ———————————————————————————————————————————————————————— */

/** Short human byte size: 0 B, 512 B, 1.5 KB, 5.0 MB … */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.max(
    0,
    Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))),
  );
  const value = bytes / 1024 ** index;
  const rounded = index === 0 || value >= 10 ? Math.round(value) : Number(value.toFixed(1));
  return `${rounded} ${units[index]}`;
}

/** File count and byte total under a set of drive roots. */
export function driveTotals(roots: OsDriveNode[]): DriveTotals {
  let count = 0;
  let bytes = 0;
  const walk = (node: OsDriveNode): void => {
    if (node.kind === "file") {
      count += 1;
      bytes += node.sizeBytes ?? 0;
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const root of roots) walk(root);
  return { count, bytes };
}

/** Compact number for tight rows: 950, 1.2K, 3.4M. */
export function compactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (Math.abs(value) >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(Math.round(value));
}

/** The usage ledger line for one agent, or null when it has no entry. */
export function usageLine(usage: UsageSummaryView | null, agentId: string): string | null {
  if (!usage) return null;
  const mine = usage.byAgent.find((entry) => entry.agentId === agentId);
  if (!mine) return null;
  return `${compactNumber(mine.total)} tokens · ${compactNumber(mine.calls)} calls`;
}

/** Memory behavior as the backend normalizes it: absent means on. */
export function memoryBehavior(settings: PublicSettingsView | null): {
  autoGenerate: boolean;
  global: boolean;
  project: boolean;
} {
  const raw = settings?.memoryBehavior ?? {};
  return {
    autoGenerate: raw.autoGenerate !== false,
    global: raw.global !== false,
    project: raw.project !== false,
  };
}

/** The workspace's default model route, named with its provider when known. */
export function defaultModelLine(settings: PublicSettingsView | null): string {
  if (!settings) return "Not loaded";
  if (!settings.defaultModel) return "None set";
  const provider = settings.providers.find((entry) => entry.id === settings.defaultProviderId);
  return provider ? `${provider.name} · ${settings.defaultModel}` : settings.defaultModel;
}

/* ————————————————————————————————————————————————————————
   External sync helpers
   ------------------------------------------------------------------
   A read that carries the same values must not churn the view, and a
   field the operator is editing must never be overwritten by a host
   update. Both rules are pure functions so they are tested directly.
   ———————————————————————————————————————————————————————— */

/** Deterministic JSON for a bridge value: object keys sorted, cycles safe. */
export function stableSignature(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    const text = JSON.stringify(value, (_key, inner) => {
      if (inner && typeof inner === "object") {
        if (seen.has(inner)) return "[cycle]";
        seen.add(inner);
        if (!Array.isArray(inner)) {
          return Object.fromEntries(
            Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          );
        }
      }
      return inner;
    });
    return text ?? "undefined";
  } catch {
    return "unserializable";
  }
}

/** The composed signature of one settings read; equal means nothing changed. */
export function agentSettingsSignature(data: AgentSettingsData): string {
  return stableSignature(data);
}

/**
 * What a text draft should show after the saved value changed underneath it:
 * a clean draft (equal to the previous saved value) follows the new value by
 * returning null (the field then reads live); a dirty draft is kept as typed.
 */
export function reconcileTextDraft(
  draft: string | null,
  previousSaved: string,
): string | null {
  if (draft === null) return null;
  if (draft === previousSaved) return null;
  return draft;
}

export type MemoryFlagKey = "autoGenerate" | "global" | "project";

/** One memory flag flipped on the settings view, for an optimistic switch. */
export function withMemoryFlag(
  settings: PublicSettingsView | null,
  key: MemoryFlagKey,
  value: boolean,
): PublicSettingsView | null {
  if (!settings) return settings;
  return {
    ...settings,
    memoryBehavior: { ...(settings.memoryBehavior ?? {}), [key]: value },
  };
}
