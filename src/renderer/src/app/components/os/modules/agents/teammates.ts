"use client";

/* ============================================================================
   AGENTS module — the coworker registry bridge
   ----------------------------------------------------------------------------
   The real coworkers come from the agent-systems snapshot
   (`agentSystems.status().teammates`), and creation/identity edits go through
   the `teammate.create` / `teammate.update` bridge. The snapshot entry is
   narrower than the create/update view ({ id, name, job, isPrimary, status }
   started it), so everything here normalizes unknown records instead of
   trusting a cast. A missing field is reported as missing by the UI, never
   guessed, and a missing bridge is a fact callers state honestly.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import { resolveEngine } from "@shared/engines";
import type { EngineId } from "@shared/engines";
import { resolveAgentName } from "@shared/identity";
import { readFace } from "./faces/spec";
import { rememberFaces } from "./faces/face-store";
import { TEAMMATE_AVATAR_GLYPHS, defaultTeammateAvatar } from "@shared/types";
import type {
  TeammateAvatarGlyph,
  TeammateCreateInput,
  TeammateModelChoice,
  TeammateUpdateInput,
} from "@shared/types";
import type { OsAgent } from "@/lib/types/selfimpulse";

export type { TeammateCreateInput, TeammateUpdateInput };

/* ————————————————————————————————————————————————————————
   The normalized coworker view
   ———————————————————————————————————————————————————————— */

/** One coworker as the registry reports it. The snapshot entry is narrower
 *  than the create/update view, so every field beyond id/name is optional and
 *  validated from `unknown` instead of trusted. */
export interface TeammateView {
  id: string;
  name: string;
  job: string;
  description?: string;
  /** Standing instructions from the status snapshot (the brief), when the
   *  registry reports them; absent for manifest agents. */
  instructions?: string;
  engineId?: EngineId;
  /** The department the registry reports, verbatim. Absent until a snapshot
   *  carries one: the view never guesses it from the engine. */
  department?: string;
  status?: string;
  model?: TeammateModelChoice;
  /** The avatar's colour in degrees; the id-seeded default when unreported. */
  avatarHue: number;
  /** The avatar's face/shape; the id-seeded default when unreported. */
  avatarGlyph: TeammateAvatarGlyph;
  /** the whole face, when one was chosen or grown from the name */
  avatarFace?: string;
  toolsCount?: number;
  createdAt?: string;
  isPrimary?: boolean;
}

/** The bridge surface this module uses; every method is optional because the
 *  preload may not expose it in this window (yet). */
export interface TeammateBridge {
  create?: (input: TeammateCreateInput) => Promise<unknown>;
  update?: (input: TeammateUpdateInput) => Promise<unknown>;
}

export function teammateBridge(): TeammateBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const bridge = window.selfimpulse?.teammate as TeammateBridge | undefined;
  return bridge && typeof bridge === "object" ? bridge : undefined;
}

/* ————————————————————————————————————————————————————————
   Normalization from unknown records
   ———————————————————————————————————————————————————————— */

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function engineOf(value: unknown): EngineId | undefined {
  return value === "personal" || value === "work" ? value : undefined;
}

function modelOf(value: unknown): TeammateModelChoice | undefined {
  const raw = recordOf(value);
  if (!raw) return undefined;
  const providerId = stringOf(raw.providerId);
  const modelId = stringOf(raw.modelId);
  return providerId && modelId ? { providerId, modelId } : undefined;
}

function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A department id from a record: a non-empty trimmed string, or nothing. */
function departmentOf(value: unknown): string | undefined {
  const id = stringOf(value)?.trim();
  return id ? id : undefined;
}

function avatarHueOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 359
    ? value
    : undefined;
}

function avatarGlyphOf(value: unknown): TeammateAvatarGlyph | undefined {
  return typeof value === "string" &&
    (TEAMMATE_AVATAR_GLYPHS as readonly string[]).includes(value)
    ? (value as TeammateAvatarGlyph)
    : undefined;
}

/** One coworker record, or null when it has no id/name to show. */
export function toTeammate(value: unknown): TeammateView | null {
  const raw = recordOf(value);
  if (!raw) return null;
  const id = stringOf(raw.id);
  const name = stringOf(raw.name);
  if (!id || !name) return null;
  const seeded = defaultTeammateAvatar(id);
  return {
    id,
    /* One resolver for every surface: the product name is never a coworker's
       name, so a row that stored it reads as the neutral placeholder. */
    name: resolveAgentName(name),
    job: stringOf(raw.job) ?? "",
    description: stringOf(raw.description),
    instructions: stringOf(raw.instructions),
    engineId: engineOf(raw.engineId),
    /* the registry may grow a department (or report a position's); carry the
       real id when present instead of inventing one later */
    department: departmentOf(raw.department) ?? departmentOf(raw.departmentId),
    status: stringOf(raw.status),
    model: modelOf(raw.model),
    avatarHue: avatarHueOf(raw.avatarHue) ?? seeded.hue,
    avatarGlyph: avatarGlyphOf(raw.avatarGlyph) ?? seeded.glyph,
    ...(readFace(stringOf(raw.avatarFace)) ? { avatarFace: raw.avatarFace as string } : {}),
    /* the create/update view calls it toolCount; the snapshot entry may
       carry toolsCount - both are the same number, neither is invented */
    toolsCount: countOf(raw.toolCount) ?? countOf(raw.toolsCount),
    createdAt: stringOf(raw.createdAt),
    isPrimary: typeof raw.isPrimary === "boolean" ? raw.isPrimary : undefined,
  };
}

/** The coworker list inside an agent-systems snapshot (or any object with a
 *  `teammates` array). Malformed entries are dropped, never rendered. */
export function teammatesFrom(snapshot: unknown): TeammateView[] {
  const raw = recordOf(snapshot);
  const list = raw && Array.isArray(raw.teammates) ? raw.teammates : [];
  const out: TeammateView[] = [];
  for (const entry of list) {
    const view = toTeammate(entry);
    if (view) out.push(view);
  }
  return out;
}

export function findTeammate(
  teammates: readonly TeammateView[],
  id: string | null | undefined,
): TeammateView | undefined {
  if (!id) return undefined;
  return teammates.find((entry) => entry.id === id);
}

/* ————————————————————————————————————————————————————————
   Presentation helpers (engine from the one registry)
   ———————————————————————————————————————————————————————— */

/** `provider · model` when the provider is known, else the bare model id. */
export function teammateModelLabel(
  view: TeammateView,
  providerName?: string | null,
): string | null {
  if (!view.model) return null;
  return providerName ? `${providerName} · ${view.model.modelId}` : view.model.modelId;
}

/** The engine's approval posture, in the words the settings rows use. */
export function approvalPosture(engineId: EngineId): string {
  const approvals = resolveEngine(engineId).approvals;
  const word = (value: string): string =>
    value === "auto" ? "automatic" : value === "auto_notify" ? "auto + notify" : "always ask";
  return `read ${word(approvals.readOnly)} · local reversible ${word(
    approvals.localReversible,
  )} · outbound or irreversible ${word(approvals.outboundOrIrreversible)}`;
}

/* ————————————————————————————————————————————————————————
   The registry snapshot hook
   ———————————————————————————————————————————————————————— */

export interface TeammatesState {
  teammates: TeammateView[];
  loading: boolean;
  error: string | null;
  /** false when this window has no agent-systems bridge at all */
  available: boolean;
  refresh: () => void;
}

/* Shared subscriber pool so create/update/delete anywhere refreshes every
   mounted surface (Sidebar, Live Matrix, Orbit, Agents) simultaneously. */
const teammateListeners = new Set<() => void>();
let sharedTeammateVersion = 0;

export function notifyTeammatesChanged(): void {
  sharedTeammateVersion += 1;
  for (const listener of teammateListeners) listener();
}

export function useTeammates(refreshKey = 0): TeammatesState {
  const [snapshot, setSnapshot] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [sharedTick, setSharedTick] = useState(sharedTeammateVersion);

  useEffect(() => {
    const sync = () => setSharedTick(sharedTeammateVersion);
    teammateListeners.add(sync);
    return () => {
      teammateListeners.delete(sync);
    };
  }, []);

  useEffect(() => {
    let live = true;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const status = api?.agentSystems?.status;
    if (!status) {
      setAvailable(false);
      setLoading(false);
      setSnapshot(null);
      return;
    }
    setAvailable(true);
    setLoading(true);
    void status()
      .then((next) => {
        if (!live) return;
        rememberFaces(teammatesFrom(next));
        setSnapshot(next);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!live) return;
        setSnapshot(null);
        setError(
          caught instanceof Error ? caught.message : "The agent registry did not answer.",
        );
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [refreshKey, generation, sharedTick]);

  const refresh = useCallback(() => {
    setGeneration((value) => value + 1);
    notifyTeammatesChanged();
  }, []);
  const teammates = useMemo(() => teammatesFrom(snapshot), [snapshot]);

  return { teammates, loading, error, available, refresh };
}

/** The department chip's honest word for a record that reports none. */
export const UNASSIGNED_DEPARTMENT = "unassigned";

/** A department worth showing: "unassigned" tells the person nothing. */
export function hasDepartment(agent: Pick<OsAgent, "department">): boolean {
  return (agent.department as string) !== UNASSIGNED_DEPARTMENT;
}

/**
 * The department an agent row shows. A reported id is carried verbatim: the
 * renderer's DepartmentId union lists ten departments while the company
 * charter has thirteen (and a fleet roster more), so the value is a
 * validated non-empty id, never flattened onto a known one. A record that
 * reports nothing says "unassigned" - the chip never claims a department the
 * registry did not state.
 */
export function agentDepartment(reported: string | undefined): OsAgent["department"] {
  const id = (reported ?? "").trim();
  return (id || UNASSIGNED_DEPARTMENT) as OsAgent["department"];
}

/** Adapt a live coworker registry entry into an `OsAgent` view so `AgentDetail`
 *  and `DetailSettings` can open any newly created coworker seamlessly. */
export function teammateToOsAgent(coworker: TeammateView): OsAgent {
  const name = resolveAgentName(coworker.name);
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || coworker.id;
  const status =
    /* "ready" means waiting for you, not working: only a live run counts */
    coworker.status === "working"
      ? "working"
      : coworker.status === "paused"
        ? "sleeping"
        : "active";
  return {
    id: coworker.id,
    name,
    slug,
    /* the engine says where it runs, not what it does: a missing job is
       reported as a generic coworker, never dressed up as "Personal Agent" */
    title: coworker.job || "Coworker",
    role: coworker.job || "Coworker",
    department: agentDepartment(coworker.department),
    status,
    description: coworker.description ?? coworker.job ?? "",
    bio: coworker.description ?? coworker.job ?? "",
    prompt: coworker.description ?? "",
    modelId: coworker.model?.modelId ?? "default",
    temperature: 0.4,
    permissions: [],
    skills: [],
    tools: [],
    commands: [],
    connectors: [],
    accentIndex: 0,
    glyph: name.slice(0, 1).toUpperCase() || "A",
    stats: {
      sessionsCompleted: 0,
      successRate: 1,
      totalTokens: 0,
      totalCost: 0,
      avgTurnsPerSession: 0,
      avgSessionMinutes: 0,
      lastActiveAt: coworker.createdAt ?? new Date().toISOString(),
    },
    createdAt: coworker.createdAt ?? new Date().toISOString(),
    isPrimary: Boolean(coworker.isPrimary),
    budgetPerSession: 0,
  };
}

/* ————————————————————————————————————————————————————————
   The engine's resolved tool surface
   ———————————————————————————————————————————————————————— */

export interface EngineToolView {
  id: string;
  pack: string;
  actionClass: string;
}

export interface EngineToolsState {
  tools: EngineToolView[];
  refused: Array<{ requested: string; reason: string }>;
  loading: boolean;
  error: string | null;
  /** false when this window has no engines bridge */
  available: boolean;
}

const EMPTY_TOOLS: EngineToolsState = {
  tools: [],
  refused: [],
  loading: false,
  error: null,
  available: true,
};

/** Reads the engine-resolved tool list once per engine. */
export function useEngineTools(engineId: EngineId | null): EngineToolsState {
  const [state, setState] = useState<EngineToolsState>(EMPTY_TOOLS);

  useEffect(() => {
    if (!engineId) {
      setState(EMPTY_TOOLS);
      return;
    }
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const effectiveTools = api?.engines?.effectiveTools;
    if (!effectiveTools) {
      setState({
        ...EMPTY_TOOLS,
        available: false,
        error: "The engine tool surface is not available in this window.",
      });
      return;
    }
    let live = true;
    setState({ ...EMPTY_TOOLS, loading: true });
    void effectiveTools({ engineId })
      .then((view) => {
        if (!live) return;
        setState({
          tools: view.tools.map((tool) => ({
            id: tool.id,
            pack: tool.pack,
            actionClass: tool.actionClass,
          })),
          refused: view.refused.map((entry) => ({
            requested: entry.requested,
            reason: entry.reason,
          })),
          loading: false,
          error: null,
          available: true,
        });
      })
      .catch((caught: unknown) => {
        if (!live) return;
        setState({
          ...EMPTY_TOOLS,
          error:
            caught instanceof Error ? caught.message : "The engine tool surface did not answer.",
        });
      });
    return () => {
      live = false;
    };
  }, [engineId]);

  return state;
}
