"use client";

/* ============================================================================
   AGENTS module - the view store
   ----------------------------------------------------------------------------
   The module's own zustand slice for what is being looked at, not data: the
   rail's search text, the last agent a creation landed on, a one-shot tab
   request the rail's context menu sends into the detail file, and the agent
   groups.

   Groups are a renderer-side organization model only. There is no backend
   store or IPC for them in this build, so they live here and persist to this
   window's localStorage (the same pattern the recents store uses). A group is
   a named set of agent ids with a colour and timestamps - it never claims to
   execute anything.

   The workspace store (os-store) keeps navigation state (activeAgentId,
   agentsTab, agentsCreateOpen); this slice holds only what is local to these
   pages, so it lives inside the module's folder instead of widening that
   store.
   ========================================================================= */

import { create } from "zustand";
import type { DetailTabTarget } from "./shared";

export interface DetailTabRequest {
  tab: DetailTabTarget;
  /** Bumped on every request so a repeat of the same tab still applies. */
  nonce: number;
}

/* ————————————————————————————————————————————————————————
   Groups
   ———————————————————————————————————————————————————————— */

/** One named group of agents - the unit the rail lists like a chat. */
export interface AgentGroup {
  id: string;
  name: string;
  /** Agent ids (manifest or registry). Unknown ids are ignored when shown. */
  memberIds: string[];
  /** One of AVATAR_COLOURS' ids; the group's identity colour. */
  colour: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentGroupInput {
  name: string;
  memberIds?: string[];
  colour?: string;
}

export const AGENT_GROUPS_STORAGE_KEY = "selfimpulse.agent-groups.v1";
const DEFAULT_GROUP_COLOUR = "mineral";

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/**
 * Tolerant parse of a persisted group list. Malformed entries are dropped,
 * member ids are deduped, and a missing colour/timestamp is filled from the
 * group's own defaults rather than invented as a second identity.
 */
export function parseAgentGroups(value: unknown): AgentGroup[] {
  if (!Array.isArray(value)) return [];
  const out: AgentGroup[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const id = stringOf(raw.id);
    const name = stringOf(raw.name);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const createdAt = stringOf(raw.createdAt) ?? new Date().toISOString();
    out.push({
      id,
      name: name.trim(),
      memberIds: Array.isArray(raw.memberIds)
        ? uniqueIds(raw.memberIds.filter((member): member is string => typeof member === "string"))
        : [],
      colour: stringOf(raw.colour) ?? DEFAULT_GROUP_COLOUR,
      createdAt,
      updatedAt: stringOf(raw.updatedAt) ?? createdAt,
    });
  }
  return out;
}

function loadGroups(): AgentGroup[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(AGENT_GROUPS_STORAGE_KEY);
    return raw ? parseAgentGroups(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function persistGroups(groups: readonly AgentGroup[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AGENT_GROUPS_STORAGE_KEY, JSON.stringify(groups));
  } catch {
    /* storage unavailable - the groups live for the session only */
  }
}

let groupCounter = 0;

/** A stable-enough unique id without a dependency. */
export function newGroupId(): string {
  groupCounter += 1;
  return `group_${Date.now().toString(36)}_${groupCounter.toString(36)}`;
}

/* ————————————————————————————————————————————————————————
   The store
   ———————————————————————————————————————————————————————— */

/** How the agents are drawn: a straight list, or faces side by side. */
export type RosterView = "list" | "tiles";
export const ROSTER_VIEW_STORAGE_KEY = "selfimpulse.roster-view.v1";

function loadRosterView(): RosterView {
  try {
    return window.localStorage.getItem(ROSTER_VIEW_STORAGE_KEY) === "tiles" ? "tiles" : "list";
  } catch {
    return "list";
  }
}

export interface AgentsViewState {
  /** The sidebar roster's drawing, remembered on this computer. */
  rosterView: RosterView;
  setRosterView: (view: RosterView) => void;
  /** Live text of the rail's search field. */
  railQuery: string;
  setRailQuery: (query: string) => void;
  /** The newest agent a creation produced, selected in the rail. */
  lastCreatedAgentId: string | null;
  noteAgentCreated: (id: string) => void;
  /** A tab the detail should open, sent from a rail row's menu. */
  detailTabRequest: DetailTabRequest | null;
  requestDetailTab: (tab: DetailTabTarget) => void;
  /** The agent groups, newest first. */
  groups: AgentGroup[];
  /** The group open in the main stage, if any. */
  activeGroupId: string | null;
  setActiveGroupId: (id: string | null) => void;
  createGroup: (input: AgentGroupInput) => AgentGroup;
  renameGroup: (id: string, name: string) => void;
  recolourGroup: (id: string, colour: string) => void;
  addGroupMember: (id: string, agentId: string) => void;
  removeGroupMember: (id: string, agentId: string) => void;
  deleteGroup: (id: string) => void;
  reset: () => void;
}

export const AGENTS_VIEW_DEFAULTS = {
  railQuery: "",
  lastCreatedAgentId: null,
  detailTabRequest: null,
  groups: [] as AgentGroup[],
  activeGroupId: null,
} satisfies Pick<
  AgentsViewState,
  "railQuery" | "lastCreatedAgentId" | "detailTabRequest" | "groups" | "activeGroupId"
>;

export const useAgentsView = create<AgentsViewState>((set, get) => ({
  ...AGENTS_VIEW_DEFAULTS,
  /* localStorage is read once, at store creation (browser only) */
  groups: loadGroups(),
  rosterView: loadRosterView(),
  setRosterView: (view) => {
    try {
      window.localStorage.setItem(ROSTER_VIEW_STORAGE_KEY, view);
    } catch {
      /* the choice still holds for this session */
    }
    set({ rosterView: view });
  },
  setRailQuery: (query) => set({ railQuery: query }),
  noteAgentCreated: (id) => set({ lastCreatedAgentId: id }),
  requestDetailTab: (tab) =>
    set((state) => ({
      detailTabRequest: { tab, nonce: (state.detailTabRequest?.nonce ?? 0) + 1 },
    })),
  setActiveGroupId: (id) => set({ activeGroupId: id }),
  createGroup: (input) => {
    const now = new Date().toISOString();
    const group: AgentGroup = {
      id: newGroupId(),
      name: input.name.trim() || "New group",
      memberIds: uniqueIds(input.memberIds ?? []),
      colour: input.colour ?? DEFAULT_GROUP_COLOUR,
      createdAt: now,
      updatedAt: now,
    };
    const groups = [group, ...get().groups];
    persistGroups(groups);
    set({ groups, activeGroupId: group.id });
    return group;
  },
  renameGroup: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const groups = get().groups.map((group) =>
      group.id === id ? { ...group, name: trimmed, updatedAt: new Date().toISOString() } : group,
    );
    persistGroups(groups);
    set({ groups });
  },
  recolourGroup: (id, colour) => {
    const groups = get().groups.map((group) =>
      group.id === id ? { ...group, colour, updatedAt: new Date().toISOString() } : group,
    );
    persistGroups(groups);
    set({ groups });
  },
  addGroupMember: (id, agentId) => {
    const groups = get().groups.map((group) =>
      group.id === id && !group.memberIds.includes(agentId)
        ? {
            ...group,
            memberIds: [...group.memberIds, agentId],
            updatedAt: new Date().toISOString(),
          }
        : group,
    );
    persistGroups(groups);
    set({ groups });
  },
  removeGroupMember: (id, agentId) => {
    const groups = get().groups.map((group) =>
      group.id === id
        ? {
            ...group,
            memberIds: group.memberIds.filter((member) => member !== agentId),
            updatedAt: new Date().toISOString(),
          }
        : group,
    );
    persistGroups(groups);
    set({ groups });
  },
  deleteGroup: (id) => {
    const groups = get().groups.filter((group) => group.id !== id);
    persistGroups(groups);
    set((state) => ({
      groups,
      activeGroupId: state.activeGroupId === id ? null : state.activeGroupId,
    }));
  },
  reset: () => {
    persistGroups([]);
    set({ ...AGENTS_VIEW_DEFAULTS });
  },
}));
