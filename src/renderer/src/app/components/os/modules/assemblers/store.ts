"use client";

import { create } from "zustand";
import {
  addNode,
  createGraph,
  type AssemblerEdge,
  type AssemblerGraph,
  type AssemblerNode,
  type AssemblerNodeKind,
  type AssemblerPortId,
} from "./graph/model";

/* ============================================================================
   ASSEMBLERS module store
   ----------------------------------------------------------------------------
   The operator's saved assemblies: the list, which one is open, and the
   mutations the header and the canvas make. The graphs themselves are the
   graph model's data (nodes / edges / validation) - this store never owns a
   second copy of that shape, it only decides which graph is active and when
   the list is written to disk.

   Persistence is guarded and tolerant in both directions:
   - writes coalesce on a trailing edge (a node drag commits every frame) and
     a refused storage write degrades to an in-memory list for the session;
   - reads validate every entry: a malformed assembly is dropped, malformed
     nodes / edges are dropped from a surviving assembly, an edge whose
     endpoints did not survive is dropped too, and an active id that points at
     nothing falls back to the first real assembly.
   ========================================================================= */

export const ASSEMBLERS_STORAGE_KEY = "selfimpulse.assemblers.v1";

/** How long rapid edits are coalesced before one storage write. */
export const ASSEMBLERS_PERSIST_MS = 150;

/** The saved list plus the open assembly, as persisted and as selected. */
export interface AssemblersSnapshot {
  assemblies: AssemblerGraph[];
  activeAssemblyId: string | null;
}

export interface AssemblersState extends AssemblersSnapshot {
  /** Create a graph with one Trigger node, make it active, and return its id. */
  createAssembly: (name?: string) => string;
  /** Add a pre-built assembly (e.g., from Auto-Build Team Stack) and make it active. */
  addAssembly: (graph: AssemblerGraph) => string;
  renameAssembly: (id: string, name: string) => void;
  /** Copy a graph (its nodes and edges too) right after the source. */
  duplicateAssembly: (id: string) => string | null;
  removeAssembly: (id: string) => void;
  /** Switch the open assembly; an unknown id falls back to the first. */
  setActiveAssembly: (id: string | null) => void;
  /** Replace the open assembly's graph (the canvas's onChange). */
  setActiveGraph: (graph: AssemblerGraph) => void;
  /** Merge an imported payload; returns how many assemblies were added. */
  importAssemblies: (payload: unknown) => number;
  /** Write any coalesced change now instead of waiting for the trailing edge. */
  save: () => void;
}

/* ————————————————————————————————————————————————————————
   Normalization (persisted data is untrusted)
   ———————————————————————————————————————————————————————— */

const NODE_KINDS: ReadonlySet<string> = new Set<AssemblerNodeKind>([
  "trigger",
  "agent",
  "gate",
  "output",
  "tool",
  "approval",
]);

const PORT_IDS: ReadonlySet<string> = new Set<AssemblerPortId>(["out", "true", "false"]);

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function finiteOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** One node, or null when it has no renderable identity / geometry. */
function normalizeNode(value: unknown): AssemblerNode | null {
  const raw = recordOf(value);
  if (!raw) return null;
  const id = textOf(raw.id);
  const label = textOf(raw.label);
  const x = finiteOf(raw.x);
  const y = finiteOf(raw.y);
  const kind =
    typeof raw.kind === "string" && NODE_KINDS.has(raw.kind)
      ? (raw.kind as AssemblerNodeKind)
      : null;
  if (!id || !label || !kind || x === null || y === null) return null;
  const node: AssemblerNode = { id, kind, label, x, y };
  const agentId = textOf(raw.agentId);
  if (agentId) node.agentId = agentId;
  if (raw.engineId === "personal" || raw.engineId === "work") node.engineId = raw.engineId;
  const config = recordOf(raw.config);
  if (config) node.config = { ...config };
  return node;
}

/** One edge, or null when malformed or attached to a node that did not survive. */
function normalizeEdge(value: unknown, nodeIds: ReadonlySet<string>): AssemblerEdge | null {
  const raw = recordOf(value);
  if (!raw) return null;
  const id = textOf(raw.id);
  const from = textOf(raw.from);
  const to = textOf(raw.to);
  const fromPort =
    typeof raw.fromPort === "string" && PORT_IDS.has(raw.fromPort)
      ? (raw.fromPort as AssemblerPortId)
      : null;
  if (!id || !from || !to || !fromPort) return null;
  if (!nodeIds.has(from) || !nodeIds.has(to)) return null;
  return { id, from, to, fromPort };
}

/**
 * One assembly from untrusted storage: requires an id and a name, keeps the
 * version the model understands, drops malformed nodes / edges (and duplicate
 * ids), and never throws on garbage.
 */
export function normalizeAssembly(value: unknown): AssemblerGraph | null {
  const raw = recordOf(value);
  if (!raw) return null;
  const id = textOf(raw.id);
  const name = textOf(raw.name);
  if (!id || !name) return null;

  const nodes: AssemblerNode[] = [];
  const nodeIds = new Set<string>();
  if (Array.isArray(raw.nodes)) {
    for (const entry of raw.nodes) {
      const node = normalizeNode(entry);
      if (!node || nodeIds.has(node.id)) continue;
      nodeIds.add(node.id);
      nodes.push(node);
    }
  }

  const edges: AssemblerEdge[] = [];
  const edgeIds = new Set<string>();
  if (Array.isArray(raw.edges)) {
    for (const entry of raw.edges) {
      const edge = normalizeEdge(entry, nodeIds);
      if (!edge || edgeIds.has(edge.id)) continue;
      edgeIds.add(edge.id);
      edges.push(edge);
    }
  }

  return { id, name, version: 1, nodes, edges };
}

/**
 * A whole persisted (or imported) payload: accepts the stored object or a
 * bare array of assemblies. Duplicate ids keep the first entry; the active id
 * must point at a surviving assembly or it falls back to the first one.
 */
export function normalizeAssemblers(value: unknown): AssemblersSnapshot {
  const raw = recordOf(value);
  const list = Array.isArray(value)
    ? value
    : raw && Array.isArray(raw.assemblies)
      ? raw.assemblies
      : [];

  const assemblies: AssemblerGraph[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const graph = normalizeAssembly(entry);
    if (!graph || seen.has(graph.id)) continue;
    seen.add(graph.id);
    assemblies.push(graph);
  }

  const requested = raw ? textOf(raw.activeAssemblyId) : null;
  const activeAssemblyId =
    requested && seen.has(requested) ? requested : (assemblies[0]?.id ?? null);
  return { assemblies, activeAssemblyId };
}

/* ————————————————————————————————————————————————————————
   Persistence: guarded storage, coalesced writes
   ———————————————————————————————————————————————————————— */

function readStored(): unknown {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ASSEMBLERS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStored(snapshot: AssemblersSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      ASSEMBLERS_STORAGE_KEY,
      JSON.stringify({ version: 1, ...snapshot }),
    );
  } catch {
    /* storage unavailable or full - the list lives for the session only */
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSnapshot: AssemblersSnapshot | null = null;

/** Write any coalesced change now (pagehide, explicit save, tests). */
export function flushAssemblersPersistence(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const pending = pendingSnapshot;
  pendingSnapshot = null;
  if (pending) writeStored(pending);
}

/** Coalesce rapid changes into one trailing write; the last edit wins. */
function persistSoon(snapshot: AssemblersSnapshot): void {
  if (typeof window === "undefined") return;
  pendingSnapshot = snapshot;
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const pending = pendingSnapshot;
    pendingSnapshot = null;
    if (pending) writeStored(pending);
  }, ASSEMBLERS_PERSIST_MS);
}

/* ————————————————————————————————————————————————————————
   Ids: the graph model's counter is deterministic and resets per launch,
   so a freshly minted id must be checked against what was loaded.
   ———————————————————————————————————————————————————————— */

function uniqueGraphId(taken: ReadonlySet<string>, seed: string): string {
  if (!taken.has(seed)) return seed;
  let n = 2;
  while (taken.has(`${seed}-${n}`)) n += 1;
  return `${seed}-${n}`;
}

/* ————————————————————————————————————————————————————————
   Pure selectors (the views read these, tests pin them)
   ———————————————————————————————————————————————————————— */

/** The open assembly, falling back to the first one when the id dangles. */
export function selectActiveAssembly(state: AssemblersSnapshot): AssemblerGraph | null {
  return state.assemblies.find((a) => a.id === state.activeAssemblyId) ?? state.assemblies[0] ?? null;
}

/** One assembly by id, or undefined. */
export function selectAssemblyById(
  assemblies: readonly AssemblerGraph[],
  id: string | null,
): AssemblerGraph | undefined {
  if (!id) return undefined;
  return assemblies.find((a) => a.id === id);
}

/** The export document - the exact JSON `importAssemblies` reads back. */
export function serializeAssemblers(assemblies: readonly AssemblerGraph[]): string {
  return JSON.stringify({ version: 1, assemblies }, null, 2);
}

/* ————————————————————————————————————————————————————————
   The store
   ———————————————————————————————————————————————————————— */

const boot = normalizeAssemblers(readStored());

export const useAssemblersStore = create<AssemblersState>((set, get) => {
  /** Set the list + active id and schedule the one trailing write. */
  const commit = (assemblies: AssemblerGraph[], activeAssemblyId = get().activeAssemblyId) => {
    set({ assemblies, activeAssemblyId });
    persistSoon({ assemblies, activeAssemblyId });
  };

  return {
    assemblies: boot.assemblies,
    activeAssemblyId: boot.activeAssemblyId,

    createAssembly: (name) => {
      const base = createGraph(name?.trim() || "Untitled assembly");
      const taken = new Set(get().assemblies.map((a) => a.id));
      const graph = taken.has(base.id) ? { ...base, id: uniqueGraphId(taken, base.id) } : base;
      /* one Trigger node so a new assembly is a runnable shape, not a blank
         page: the canvas opens on something the operator can extend. */
      const { graph: seeded } = addNode(graph, {
        kind: "trigger",
        label: "Trigger",
        x: 320,
        y: 200,
      });
      commit([...get().assemblies, seeded], seeded.id);
      return seeded.id;
    },

    addAssembly: (graph) => {
      const taken = new Set(get().assemblies.map((a) => a.id));
      const id = uniqueGraphId(taken, graph.id);
      const next: AssemblerGraph = {
        ...graph,
        id,
        version: 1,
        nodes: graph.nodes.map((node) => ({ ...node })),
        edges: graph.edges.map((edge) => ({ ...edge })),
      };
      commit([...get().assemblies, next], next.id);
      return next.id;
    },

    renameAssembly: (id, name) => {
      const clean = name.trim();
      if (!clean || !get().assemblies.some((a) => a.id === id)) return;
      commit(get().assemblies.map((a) => (a.id === id ? { ...a, name: clean } : a)));
    },

    duplicateAssembly: (id) => {
      const source = get().assemblies.find((a) => a.id === id);
      if (!source) return null;
      const taken = new Set(get().assemblies.map((a) => a.id));
      const copy: AssemblerGraph = {
        ...source,
        id: uniqueGraphId(taken, source.id),
        name: `${source.name} copy`,
        nodes: source.nodes.map((node) => ({ ...node })),
        edges: source.edges.map((edge) => ({ ...edge })),
      };
      const assemblies = [...get().assemblies];
      assemblies.splice(assemblies.findIndex((a) => a.id === id) + 1, 0, copy);
      commit(assemblies, copy.id);
      return copy.id;
    },

    removeAssembly: (id) => {
      const current = get().assemblies;
      const index = current.findIndex((a) => a.id === id);
      if (index < 0) return;
      const assemblies = current.filter((a) => a.id !== id);
      const activeAssemblyId =
        get().activeAssemblyId === id
          ? (assemblies[index]?.id ?? assemblies[index - 1]?.id ?? null)
          : get().activeAssemblyId;
      commit(assemblies, activeAssemblyId);
    },

    setActiveAssembly: (id) => {
      const assemblies = get().assemblies;
      const activeAssemblyId =
        id && assemblies.some((a) => a.id === id) ? id : (assemblies[0]?.id ?? null);
      set({ activeAssemblyId });
      persistSoon({ assemblies, activeAssemblyId });
    },

    setActiveGraph: (graph) => {
      /* the list key never drifts: the incoming id is pinned to the slot it
         arrived through, whatever the canvas handed back. The selector's
         fallback keeps edits working even if the active id ever dangles. */
      const active = selectActiveAssembly(get());
      if (!active) return;
      commit(
        get().assemblies.map((a) => (a.id === active.id ? { ...graph, id: active.id } : a)),
        active.id,
      );
    },

    importAssemblies: (payload) => {
      const imported = normalizeAssemblers(payload);
      /* a file holding one bare graph is a valid import too */
      const graphs =
        imported.assemblies.length > 0
          ? imported.assemblies
          : [normalizeAssembly(payload)].filter((g): g is AssemblerGraph => g !== null);
      if (graphs.length === 0) return 0;
      const taken = new Set(get().assemblies.map((a) => a.id));
      const added: AssemblerGraph[] = [];
      for (const graph of graphs) {
        const id = uniqueGraphId(taken, graph.id);
        taken.add(id);
        added.push({ ...graph, id });
      }
      commit(
        [...get().assemblies, ...added],
        added[added.length - 1]?.id ?? get().activeAssemblyId,
      );
      return added.length;
    },

    save: () => {
      pendingSnapshot = {
        assemblies: get().assemblies,
        activeAssemblyId: get().activeAssemblyId,
      };
      flushAssemblersPersistence();
    },
  };
});

/* a coalesced write still in flight must land before the window goes away */
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushAssemblersPersistence);
}
