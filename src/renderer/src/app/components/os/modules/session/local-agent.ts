import { useEffect, useMemo, useSyncExternalStore } from "react";
import { DEFAULT_AGENT_NAME } from "@shared/identity";
import type { EngineId } from "@shared/engines";
import type { AgentSettings } from "@/lib/agent-settings";
import { useAgentSettings } from "@/lib/agent-settings";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { useAgentsView } from "../agents/agents-view-store";
import { rememberFaces } from "../agents/faces/face-store";
import {
  teammateToOsAgent,
  teammatesFrom,
  UNASSIGNED_DEPARTMENT,
  type TeammateView,
} from "../agents/teammates";

/* ============================================================================
   SESSION MODULE — agent identity
   ----------------------------------------------------------------------------
   Two rosters can name a session's agent, and the session reads both:
     1. the manifest roster on the boot store (OsAgent rows), and
     2. the live teammate registry (agentSystems.status().teammates) — the
        same source the Agents module lists. The boot roster is empty by
        design in this build, so the registry is usually the only real one.
   An id neither roster knows resolves to an HONEST placeholder that keeps
   the id as its name: a session never silently wears another agent's
   identity. With no id at all, the local primary is shown as the default.

   The registry read is shared module-wide (one request per mount wave, a
   version counter for subscribers), so the header, the composer pill and
   the thread all agree on the same roster without three bridge calls.
   ========================================================================= */

export const LOCAL_AGENT: OsAgent = {
  id: "agent-local",
  /* The speaker's name is a coworker's, never the product's; the owner's
     chosen name (when one exists) comes from the registry view instead. */
  name: DEFAULT_AGENT_NAME,
  slug: "coworker",
  title: "Your local coworker",
  role: "Coworker",
  /* the local primary reports no department: honest "unassigned", never a
     claimed org seat */
  department: UNASSIGNED_DEPARTMENT as OsAgent["department"],
  status: "active",
  description: "The local coworker in this workspace.",
  bio: "Runs locally inside SelfImpulse. Connect a model in Settings to start chatting.",
  prompt: "",
  modelId: "",
  temperature: 0,
  permissions: [],
  skills: [],
  tools: [],
  commands: [],
  connectors: [],
  accentIndex: 0,
  glyph: "A",
  stats: {
    sessionsCompleted: 0,
    successRate: 0,
    totalTokens: 0,
    totalCost: 0,
    avgTurnsPerSession: 0,
    avgSessionMinutes: 0,
    lastActiveAt: new Date(0).toISOString(),
  },
  createdAt: new Date(0).toISOString(),
  isPrimary: true,
  budgetPerSession: 0,
};

/** The local primary's id: a session carrying it (or nothing) is the default. */
export const PRIMARY_AGENT_ID = LOCAL_AGENT.id;

/* ————————————————————————————————————————————————————————
   The live teammate registry (shared, one read per mount wave)
   ———————————————————————————————————————————————————————— */

export type AgentRegistryReadState = "idle" | "loading" | "ready" | "unavailable";

interface RegistryEntry {
  teammate: TeammateView;
  agent: OsAgent;
}

let registryEntries: readonly RegistryEntry[] = [];
let registryViews: readonly TeammateView[] = [];
let registryReadState: AgentRegistryReadState = "idle";
let registryVersion = 0;
let registryRequest: Promise<void> | null = null;
const registryListeners = new Set<() => void>();

function publishRegistry(
  entries: readonly RegistryEntry[],
  state: AgentRegistryReadState,
): void {
  registryEntries = entries;
  registryViews = entries.map((entry) => entry.teammate);
  rememberFaces(registryViews);
  registryReadState = state;
  registryVersion += 1;
  for (const listener of registryListeners) listener();
}

function subscribeRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

function registrySnapshot(): number {
  return registryVersion;
}

/**
 * Read the real teammate registry once and cache it for synchronous
 * lookups. Fail-soft: an absent or failing bridge is a stated
 * "unavailable", never an invented roster.
 */
export function refreshAgentRegistry(): Promise<void> {
  if (registryRequest) return registryRequest;
  const status =
    typeof window !== "undefined"
      ? window.selfimpulse?.agentSystems?.status
      : undefined;
  if (!status) {
    if (registryReadState !== "unavailable") {
      publishRegistry(registryEntries, "unavailable");
    }
    return Promise.resolve();
  }
  if (registryReadState !== "loading") {
    publishRegistry(registryEntries, "loading");
  }
  registryRequest = Promise.resolve()
    .then(() => status())
    .then((snapshot) => {
      const entries = teammatesFrom(snapshot).map((teammate) => ({
        teammate,
        agent: teammateToOsAgent(teammate),
      }));
      publishRegistry(entries, "ready");
    })
    .catch(() => {
      /* the read is honestly unavailable: keep what was already known */
      publishRegistry(registryEntries, "unavailable");
    })
    .finally(() => {
      registryRequest = null;
    });
  return registryRequest;
}

/** Test seam: forget the cached registry (the next mount re-reads it). */
export function resetAgentRegistryCache(): void {
  registryEntries = [];
  registryViews = [];
  registryReadState = "idle";
  registryRequest = null;
  publishRegistry([], "idle");
}

export interface AgentRegistryState {
  teammates: readonly TeammateView[];
  state: AgentRegistryReadState;
}

/** The registry's record for an id, when the shared read has it. */
export function registryTeammate(id: string | undefined): TeammateView | undefined {
  return id ? registryViews.find((view) => view.id === id) : undefined;
}

/** The same record, re-read whenever the shared registry changes. */
export function useRegistryTeammate(id: string | undefined): TeammateView | undefined {
  useSyncExternalStore(subscribeRegistry, registrySnapshot, registrySnapshot);
  /* the first page to draw a face starts the read, whichever page that is */
  useEffect(() => {
    if (registryReadState === "idle") void refreshAgentRegistry();
  }, []);
  return registryTeammate(id);
}

/** Subscribe to the shared teammate registry (mounting triggers the read).
 *  The agents module publishes the newest created id; when that changes the
 *  registry re-reads, so an agent created while this window is open resolves
 *  in the session header instead of waiting for a reload. */
export function useAgentRegistry(): AgentRegistryState {
  useSyncExternalStore(subscribeRegistry, registrySnapshot, registrySnapshot);
  const lastCreatedAgentId = useAgentsView((s) => s.lastCreatedAgentId);
  useEffect(() => {
    void refreshAgentRegistry();
  }, [lastCreatedAgentId]);
  return { teammates: registryViews, state: registryReadState };
}

/* ————————————————————————————————————————————————————————
   Resolution
   ———————————————————————————————————————————————————————— */

/** The primitive avatar's six-tone ladder, picked stably from a stored hue. */
export function accentIndexForHue(hue: number): number {
  const normalized = ((Math.trunc(hue) % 360) + 360) % 360;
  return Math.floor(normalized / 60) % 6;
}

/** One registry coworker as the session's `OsAgent` view. */
export function teammateToSessionAgent(teammate: TeammateView): OsAgent {
  return {
    ...teammateToOsAgent(teammate),
    accentIndex: accentIndexForHue(teammate.avatarHue),
  };
}

/** Manifest rows first, then registry rows; the first view of an id wins. */
export function mergeAgentViews(
  manifest: readonly OsAgent[],
  registry: readonly OsAgent[],
): OsAgent[] {
  const seen = new Set<string>();
  const out: OsAgent[] = [];
  for (const agent of [...manifest, ...registry]) {
    if (seen.has(agent.id)) continue;
    seen.add(agent.id);
    out.push(agent);
  }
  return out;
}

/** Every agent this window can name: the manifest roster + the live registry. */
export function useAgentRoster(): OsAgent[] {
  const bootAgents = useOsBoot((s) => s.data.agents);
  const { teammates } = useAgentRegistry();
  return useMemo(
    () => mergeAgentViews(bootAgents, teammates.map(teammateToSessionAgent)),
    [bootAgents, teammates],
  );
}

/**
 * Resolve an agent id against the live boot roster, then the teammate
 * registry. Never invents a different agent: an id nothing knows stays that
 * id (the caller can still show the primary as an explicit default).
 */
export function lookupAgent(id: string | null | undefined): OsAgent | undefined {
  if (!id) return undefined;
  const boot = useOsBoot.getState().data.agents.find((a) => a.id === id);
  if (boot) return boot;
  return registryEntries.find((entry) => entry.teammate.id === id)?.agent;
}

/** The honest identity of an id no roster could name: the id itself. */
export function unresolvedAgent(id: string): OsAgent {
  return {
    ...LOCAL_AGENT,
    id,
    name: id,
    slug: id,
    title: "Agent not in this window's roster",
    description: "",
    bio: "",
    glyph: id.slice(0, 1).toUpperCase() || "A",
    accentIndex: 1,
    isPrimary: false,
  };
}

/** The agent for a turn: the named one, the primary default, or the id. */
export function agentOrLocal(id: string | null | undefined): OsAgent {
  if (!id || id === PRIMARY_AGENT_ID) return LOCAL_AGENT;
  return lookupAgent(id) ?? unresolvedAgent(id);
}

/** One session's agent identity as the header, composer and thread read it. */
export interface SessionAgentIdentity {
  /** the resolved agent view (or the honest placeholder) */
  agent: OsAgent;
  /** the engine the agent runs on, when a real source reports one */
  engineId: EngineId | null;
  /** the session names no specific agent: this is the primary default */
  isDefault: boolean;
  /** the requested id no roster could resolve */
  unresolvedId?: string;
}

export interface SessionAgentSources {
  id?: string | null;
  bootAgents: readonly OsAgent[];
  teammates: readonly TeammateView[];
  agentSettings: AgentSettings;
}

/**
 * The one identity rule (pure, so it is testable without a window):
 *   · no id / the local primary → the owner's roster when one exists (its
 *     primary agent, else the first known), and only the local primary -
 *     marked default - when the roster is empty;
 *   · a manifest agent → that agent;
 *   · a registry coworker → its normalized view;
 *   · anything else → the id itself as an honest, unresolved agent.
 * The engine comes from the coworker registry's own report first, then the
 * operator's stored per-agent choice. Never guessed from a task's mode.
 */
export function resolveSessionAgent(
  sources: SessionAgentSources,
): SessionAgentIdentity {
  const { bootAgents, teammates, agentSettings } = sources;
  const id = sources.id?.trim() || null;
  const engineOf = (agentId: string, teammate?: TeammateView): EngineId | null =>
    teammate?.engineId ?? agentSettings.engine[agentId] ?? null;

  if (!id || id === PRIMARY_AGENT_ID) {
    /* no specific agent named: the owner's roster is the real default. The
       primary coworker wins, then any known agent (a manifest row before a
       registry row); only the local placeholder - when nothing exists - is
       marked Default. */
    const primaryBoot = bootAgents.find((entry) => entry.isPrimary);
    if (primaryBoot) {
      return { agent: primaryBoot, engineId: engineOf(primaryBoot.id), isDefault: false };
    }
    const primaryTeammate = teammates.find((entry) => entry.isPrimary);
    if (primaryTeammate) {
      return {
        agent: teammateToSessionAgent(primaryTeammate),
        engineId: engineOf(primaryTeammate.id, primaryTeammate),
        isDefault: false,
      };
    }
    const firstBoot = bootAgents[0];
    if (firstBoot) {
      return { agent: firstBoot, engineId: engineOf(firstBoot.id), isDefault: false };
    }
    const firstTeammate = teammates[0];
    if (firstTeammate) {
      return {
        agent: teammateToSessionAgent(firstTeammate),
        engineId: engineOf(firstTeammate.id, firstTeammate),
        isDefault: false,
      };
    }
    return { agent: LOCAL_AGENT, engineId: engineOf(PRIMARY_AGENT_ID), isDefault: true };
  }
  const boot = bootAgents.find((agent) => agent.id === id);
  const teammate = teammates.find((entry) => entry.id === id);
  if (boot) {
    return { agent: boot, engineId: engineOf(boot.id, teammate), isDefault: false };
  }
  if (teammate) {
    return {
      agent: teammateToSessionAgent(teammate),
      engineId: engineOf(teammate.id, teammate),
      isDefault: false,
    };
  }
  return {
    agent: unresolvedAgent(id),
    engineId: engineOf(id),
    isDefault: false,
    unresolvedId: id,
  };
}

/**
 * The id a session's identity resolves first. A specific agent the session
 * names always wins. When it names only the local primary (or nothing), the
 * persisted history's agent id stands in next - a backend task record carries
 * no agent id, so the saved conversation is the real record of who answered -
 * then the operator's pending draft pick. The local primary stays the answer
 * only when none of those exist.
 */
export function preferredSessionAgentId(input: {
  sessionAgentId?: string | null;
  draftAgentId?: string | null;
  persistedAgentId?: string | null;
}): string | null {
  const sessionId = input.sessionAgentId?.trim() || null;
  if (sessionId && sessionId !== PRIMARY_AGENT_ID) return sessionId;
  const persisted = input.persistedAgentId?.trim() || null;
  if (persisted && persisted !== PRIMARY_AGENT_ID) return persisted;
  const draft = input.draftAgentId?.trim() || null;
  if (draft && draft !== PRIMARY_AGENT_ID) return draft;
  return sessionId;
}

/** The live identity of one session's agent (registry-backed). */
export function useSessionAgent(
  agentId: string | null | undefined,
): SessionAgentIdentity {
  const bootAgents = useOsBoot((s) => s.data.agents);
  const { teammates } = useAgentRegistry();
  const agentSettings = useAgentSettings();
  return useMemo(
    () => resolveSessionAgent({ id: agentId, bootAgents, teammates, agentSettings }),
    [agentId, bootAgents, teammates, agentSettings],
  );
}
