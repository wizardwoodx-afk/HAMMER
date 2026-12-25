"use client";

/* ============================================================================
   THE AGENT MATRIX — who you have, in a grid you arrange
   ----------------------------------------------------------------------------
   Agents sit as face tiles, up to six across. The owner chooses how many fit
   in a row, which tiles are wide, and the order — and can move tiles by
   dragging them or by keyboard (pick up with Space, arrows move, Space drops,
   Escape puts it back). The choice is kept on this computer, like the
   sidebar's width: one small record, guarded reads, honest defaults.

   Saved order first, then anyone new in the order they arrived: a tile the
   owner placed never jumps when a new agent is made, and an agent who left
   simply stops appearing.
   ========================================================================= */

import { create } from "zustand";

export type MatrixColumns = 3 | 4 | 5 | 6;

export const MATRIX_COLUMNS: readonly MatrixColumns[] = [3, 4, 5, 6];
export const MATRIX_DEFAULT_COLUMNS: MatrixColumns = 4;

const MATRIX_KEY = "selfimpulse:agent-matrix:v1";

export interface AgentMatrixData {
  cols: MatrixColumns;
  /** Agent ids in the owner's order. */
  order: string[];
  /** Agent ids drawn twice as wide. */
  wide: string[];
}

const EMPTY: AgentMatrixData = { cols: MATRIX_DEFAULT_COLUMNS, order: [], wide: [] };

function isColumns(value: unknown): value is MatrixColumns {
  return value === 3 || value === 4 || value === 5 || value === 6;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !entry || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/** The kept matrix, read defensively: anything off-shape falls back whole. */
export function readAgentMatrix(): AgentMatrixData {
  try {
    const raw = localStorage.getItem(MATRIX_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<AgentMatrixData> | null;
    if (!parsed || typeof parsed !== "object") return { ...EMPTY };
    return {
      cols: isColumns(parsed.cols) ? parsed.cols : MATRIX_DEFAULT_COLUMNS,
      order: stringList(parsed.order),
      wide: stringList(parsed.wide),
    };
  } catch {
    return { ...EMPTY };
  }
}

function writeAgentMatrix(data: AgentMatrixData): void {
  try {
    localStorage.setItem(MATRIX_KEY, JSON.stringify(data));
  } catch {
    /* storage unavailable — the arrangement still applies for this session */
  }
}

/** The roster in the owner's order: placed tiles first, newcomers after. */
export function orderAgents<T extends { id: string }>(agents: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...agents].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0;
  });
}

/** Move one id to a position (clamped); unknown ids and no-ops pass through. */
export function moveId(order: readonly string[], id: string, toIndex: number): string[] {
  const from = order.indexOf(id);
  if (from === -1) return [...order];
  const to = Math.max(0, Math.min(order.length - 1, Math.round(toIndex)));
  if (to === from) return [...order];
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/**
 * One keyboard move in the grid: Left/Right walk one tile, Up/Down jump a
 * whole row, Home/End take the ends. Returns the new order, or null when the
 * key is not a matrix move.
 */
export function moveByKey(
  order: readonly string[],
  id: string,
  key: string,
  cols: MatrixColumns,
): string[] | null {
  const from = order.indexOf(id);
  if (from === -1) return null;
  let to: number;
  switch (key) {
    case "ArrowLeft":
      to = from - 1;
      break;
    case "ArrowRight":
      to = from + 1;
      break;
    case "ArrowUp":
      to = from - cols;
      break;
    case "ArrowDown":
      to = from + cols;
      break;
    case "Home":
      to = 0;
      break;
    case "End":
      to = order.length - 1;
      break;
    default:
      return null;
  }
  return moveId(order, id, to);
}

/** Toggle one tile wide; the list keeps at most one entry per agent. */
export function toggleWideId(wide: readonly string[], id: string): string[] {
  return wide.includes(id) ? wide.filter((entry) => entry !== id) : [...wide, id];
}

/** Face size per density: six across still leaves a readable face. */
export function faceSizeFor(cols: MatrixColumns, wide: boolean): number {
  if (wide) return 48;
  switch (cols) {
    case 3:
      return 50;
    case 4:
      return 44;
    case 5:
      return 38;
    case 6:
      return 34;
  }
}

interface AgentMatrixState extends AgentMatrixData {
  /** Rearranging is a mode, not a kept choice: grips show only while it is on. */
  arranging: boolean;
  setCols: (cols: MatrixColumns) => void;
  setOrder: (order: readonly string[]) => void;
  toggleWide: (id: string) => void;
  setArranging: (next: boolean) => void;
}

export const useAgentMatrix = create<AgentMatrixState>((set, get) => {
  const saved = readAgentMatrix();
  const persist = () => {
    const { cols, order, wide } = get();
    writeAgentMatrix({ cols, order, wide });
  };
  return {
    ...saved,
    arranging: false,
    setCols: (cols) => {
      set({ cols });
      persist();
    },
    setOrder: (order) => {
      set({ order: [...order] });
      persist();
    },
    toggleWide: (id) => {
      set((state) => ({ wide: toggleWideId(state.wide, id) }));
      persist();
    },
    setArranging: (arranging) => set({ arranging }),
  };
});
