"use client";

/* ============================================================================
   ORBIT — the island's memory
   ----------------------------------------------------------------------------
   One queue, front-loaded: the newest note fronts the island, older notes
   peek behind it, anything past six falls off the back. `push` with a
   caller-chosen id replaces in place (the notice feed re-announces by id);
   duration 0 (or Infinity from the old toast API) means sticky — the board
   keeps it until a human dismisses it.
   ========================================================================= */

import { create } from "zustand";
import type { ReactNode } from "react";

export type OrbitKind = "success" | "error" | "warning" | "info" | "message" | "custom";

export interface OrbitAction {
  label: string;
  onClick: () => void;
}

export interface OrbitNoteInput {
  kind: OrbitKind;
  title?: string;
  description?: string;
  action?: OrbitAction;
  /** milliseconds on screen; 0 or Infinity = sticky until dismissed */
  duration?: number;
  /** custom render (the notice feed's cards) */
  node?: ReactNode;
}

export interface OrbitNote extends OrbitNoteInput {
  id: string;
  duration: number;
  bornAt: number;
}

const MAX_NOTES = 6;
let counter = 0;

function nextId(): string {
  counter += 1;
  return `orbit-${counter}-${Date.now().toString(36)}`;
}

interface OrbitState {
  notes: OrbitNote[];
  push: (input: OrbitNoteInput, forcedId?: string) => string;
  dismiss: (id?: string) => void;
  clear: () => void;
}

export const useOrbitStore = create<OrbitState>((set) => ({
  notes: [],
  push: (input, forcedId) => {
    const id = forcedId ?? nextId();
    const raw = input.duration ?? 4000;
    const note: OrbitNote = {
      ...input,
      id,
      duration: raw === Infinity ? 0 : raw,
      bornAt: Date.now(),
    };
    set((state) => {
      const rest = state.notes.filter((n) => n.id !== id);
      return { notes: [note, ...rest].slice(0, MAX_NOTES) };
    });
    return id;
  },
  dismiss: (id) =>
    set((state) => ({
      notes: id === undefined ? [] : state.notes.filter((n) => n.id !== id),
    })),
  clear: () => set({ notes: [] }),
}));

/** Test/host helper: the live queue, front first. */
export function orbitNotes(): OrbitNote[] {
  return useOrbitStore.getState().notes;
}
