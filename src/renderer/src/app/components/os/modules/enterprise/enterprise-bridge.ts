/* Typed window over the preload bridge for the Enterprise/Mission Control
   panels. Every method is optional so a partially wired window degrades to an
   honest "unavailable in this window" state instead of a crash. No mock data. */

import type {
  MissionSummaryView,
  PolicySimulateInput,
  PolicySimulateView,
  ReceiptSummaryView,
  ReceiptVerifyView,
  ReceiptView
} from "@shared/enterprise";
import type { DlpInspection } from "@shared/governance";

/** Mirror of the main-process HorizonMission view (agent/horizonMission.ts). */
export interface HorizonStepRow {
  id: string;
  title: string;
  description?: string;
  kind?: string;
  status: string;
  attempts?: number;
  taskId?: string;
  lastError?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface HorizonMissionRow {
  id: string;
  goal: string;
  title?: string;
  status: string;
  steps: HorizonStepRow[];
  folder?: string;
  permissionMode?: string;
  note?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface HorizonMissionCreateInput {
  goal: string;
  folder?: string;
  permissionMode?: "manual" | "auto" | "plan" | "skip";
  title?: string;
}

export interface EnterpriseMissionBridge {
  missionList?: () => Promise<MissionSummaryView[]>;
  missionGet?: (missionId: string) => Promise<MissionSummaryView | null>;
  missionApprove?: (input: {
    missionId: string;
    approve: boolean;
    by: string;
    note?: string;
  }) => Promise<MissionSummaryView | null>;
  missionCancel?: (missionId: string) => Promise<MissionSummaryView | null>;
  missionResume?: (missionId: string) => Promise<MissionSummaryView | null>;
  missionReconcile?: (
    missionId: string,
    resolution?: "done" | "failed"
  ) => Promise<MissionSummaryView | null>;
  missionStartRepoScan?: (root: string) => Promise<MissionSummaryView>;
  horizonMissionList?: () => Promise<HorizonMissionRow[]>;
  horizonMissionGet?: (id: string) => Promise<HorizonMissionRow | null>;
  horizonMissionCreate?: (input: HorizonMissionCreateInput) => Promise<HorizonMissionRow>;
  horizonMissionCancel?: (id: string) => Promise<HorizonMissionRow | null>;
  horizonMissionResume?: (id: string) => Promise<HorizonMissionRow>;
}

export interface EnterpriseReceiptBridge {
  receiptSummary?: () => Promise<ReceiptSummaryView>;
  receiptRecent?: (limit?: number) => Promise<ReceiptView[]>;
  receiptVerify?: () => Promise<ReceiptVerifyView>;
  /** The preload's real name; policySimulate is accepted as an alias. */
  governanceSimulate?: (input: PolicySimulateInput) => Promise<PolicySimulateView>;
  policySimulate?: (input: PolicySimulateInput) => Promise<PolicySimulateView>;
  inspectDlp?: (text: string) => Promise<DlpInspection>;
}

export function enterpriseBridge<T>(): Partial<T> | undefined {
  const api = (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  return api && typeof api === "object" ? (api as Partial<T>) : undefined;
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.trim() ? err.message : fallback;
}

export function asRowArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}
