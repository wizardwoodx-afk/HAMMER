"use client";

import { create } from "zustand";
import { useEffect } from "react";
import type { BackendCredits, SecurityPosture } from "@shared/types";
import { loadBackendDomains } from "@/lib/api/os-bridge";
import type {
  DepartmentLoad,
  Department,
  KpiStat,
  OsAgent,
  OsApp,
  OsAuditEvent,
  OsChangeRequest,
  OsComputer,
  OsConnector,
  OsDriveFolder,
  OsDriveNode,
  OsGoal,
  OsMember,
  OsMemoryDoc,
  OsMessage,
  OsModel,
  OsProvider,
  OsSessionSummary,
  OsSkill,
  OsSpace,
  OsSwarm,
  OsTrigger,
  TokenSeries,
} from "@/lib/types/selfimpulse";

/* ============================================================================
   SELFIMPULSE — Boot store
   The workspace's first paint of data. There is NO seeded/static catalog:
   every domain starts empty and stays empty until a real source (the
   desktop bridge / a connected backend) provides rows. Modules render
   their EmptyState instead of invented company data.
   React hook: useBootData() at the bottom.
   ========================================================================= */

export interface BootData {
  agents: OsAgent[];
  departments: Department[];
  spaces: OsSpace[];
  sessions: OsSessionSummary[];
  providers: OsProvider[];
  models: OsModel[];
  /** the workspace's default route (from settings) */
  defaultProviderId: string | null;
  defaultModel: string | null;
  connectors: OsConnector[];
  skills: OsSkill[];
  triggers: OsTrigger[];
  apps: OsApp[];
  goals: OsGoal[];
  memoryDocs: OsMemoryDoc[];
  messages: OsMessage[];
  changeRequests: OsChangeRequest[];
  auditEvents: OsAuditEvent[];
  driveRoots: OsDriveNode[];
  driveFolders: OsDriveFolder[];
  members: OsMember[];
  computers: OsComputer[];
  swarms: OsSwarm[];
  kpis: KpiStat[];
  usageSeries: TokenSeries | null;
  departmentLoad: DepartmentLoad[];
  /** live posture from the main process (security module) */
  securityPosture: SecurityPosture | null;
  /** the signed-in backend's plan/credits (billing module) */
  credits: BackendCredits | null;
}

const EMPTY_BOOT: BootData = {
  agents: [],
  departments: [],
  spaces: [],
  sessions: [],
  providers: [],
  models: [],
  defaultProviderId: null,
  defaultModel: null,
  connectors: [],
  skills: [],
  triggers: [],
  apps: [],
  goals: [],
  memoryDocs: [],
  messages: [],
  changeRequests: [],
  auditEvents: [],
  driveRoots: [],
  driveFolders: [],
  members: [],
  computers: [],
  swarms: [],
  kpis: [],
  usageSeries: null,
  departmentLoad: [],
  securityPosture: null,
  credits: null,
};

interface BootState {
  data: BootData;
  loaded: Record<string, boolean>;
  loading: boolean;
  error: string | null;
  /** per-domain rejection reasons from the boot read (module error states) */
  domainErrors: Partial<Record<string, string>>;
  load: () => Promise<void>;
  /** re-read every boot domain, clearing the cached hydration first */
  reload: () => Promise<void>;
}

/* ——— domains ———
   Domain keys are retained so module loading gates (loaded[domain]) keep
   working. The values come from the desktop backend (see lib/api/os-bridge);
   a domain the backend does not own stays empty. */

type DomainKey =
  | "agents"
  | "spaces"
  | "sessions"
  | "providers"
  | "connectors"
  | "skills"
  | "triggers"
  | "apps"
  | "goals"
  | "memory"
  | "inbox"
  | "review"
  | "audit"
  | "drive"
  | "members"
  | "computers"
  | "swarms"
  | "analytics";

const DOMAIN_KEYS: DomainKey[] = [
  "agents", "spaces", "sessions", "providers", "connectors", "skills",
  "triggers", "apps", "goals", "memory", "inbox", "review", "audit",
  "drive", "members", "computers", "swarms", "analytics",
];

/* one hydration per window: every module mounts the hook, the backend is
   asked once */
let backendHydration: Promise<void> | null = null;
/* one load per window too: a concurrent caller joins the in-flight load
   instead of returning before the gates open */
let inFlightLoad: Promise<void> | null = null;

export const useOsBoot = create<BootState>((set, get) => ({
  data: EMPTY_BOOT,
  loaded: {},
  loading: false,
  error: null,
  domainErrors: {},

  load: async () => {
    /* a second mount joins the running load; returning early left it reading
       `loaded` flags that were still unset */
    if (inFlightLoad) return inFlightLoad;
    inFlightLoad = (async () => {
      set({ loading: true, error: null });

      backendHydration ??= loadBackendDomains()
        .then(({ domainErrors, ...patch }) => {
          set((s) => ({
            data: { ...s.data, ...patch },
            domainErrors: domainErrors ?? {},
          }));
        })
        .catch((err: unknown) => {
          /* a failed bridge read is not a dead shell: keep the data we have and
             let the modules show their error/empty states */
          set({
            error: err instanceof Error ? err.message : "backend data unavailable",
          });
          backendHydration = null;
        });

      await backendHydration;

      /* every domain is answered (or honestly empty) — open the gates */
      const loaded: Record<string, boolean> = {};
      for (const key of DOMAIN_KEYS) loaded[key] = true;
      set({ loaded, loading: false });
    })().finally(() => {
      inFlightLoad = null;
    });
    return inFlightLoad;
  },

  reload: async () => {
    /* an explicit retry must not join the cached hydration: drop it so the
       next load really re-reads the bridge */
    backendHydration = null;
    await get().load();
  },
}));

/* ——— the one hook the shell uses ——— */

export function useBootData(): BootData {
  const data = useOsBoot((s) => s.data);
  const load = useOsBoot((s) => s.load);

  useEffect(() => {
    void load();
  }, [load]);

  return data;
}

/* ——— derived helpers over boot data ——— */

export function countUnread(data: BootData): number {
  return data.messages.filter((m) => m.unread).length;
}

export function openReviews(data: BootData): number {
  return data.changeRequests.filter(
    (cr) => cr.status === "open" || cr.status === "changes_requested",
  ).length;
}

export function runningSessions(data: BootData): number {
  return data.sessions.filter(
    (s) => s.status === "running" || s.status === "waiting",
  ).length;
}
