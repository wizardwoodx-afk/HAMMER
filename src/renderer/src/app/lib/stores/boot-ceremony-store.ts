"use client";

import { create } from "zustand";

/* ============================================================================
   SELFIMPULSE — Boot ceremony store
   The cold-start ritual's memory: whether this browser has ever seen the
   full ceremony, and whether the stage is currently up. First visit plays
   it once; every later load goes straight to work — until the operator
   asks for an encore from settings, which never touches the once-flag.
   ========================================================================= */

const CEREMONY_STORAGE_KEY = "selfimpulse.boot-ceremony.v1";

export type CeremonyPhase =
  | "idle"     /* the stage is dark — no ceremony this load */
  | "post"     /* firmware: the wordmark wakes, the progress line runs */
  | "kernel"   /* the kernel logs its first lines */
  | "modules"  /* the module grid lights up in waves */
  | "ready"    /* full — the ceremony dissolves into the shell */
  | "done";    /* the stage has fallen; the shell owns the room */

interface BootCeremonyState {
  phase: CeremonyPhase;
  /** true once this browser has seen the full ceremony at least once */
  played: boolean;
  setPhase: (phase: CeremonyPhase) => void;
  /** The mount-time handshake: plays only if this browser never has. */
  prime: () => void;
  /** The encore: force the stage up regardless of the once-flag. */
  replay: () => void;
  /** Bring the stage down now (called by the ceremony itself). */
  dismiss: () => void;
}

function hasPlayedBefore(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(CEREMONY_STORAGE_KEY) === "played";
  } catch {
    return true;
  }
}

function markPlayed() {
  try {
    window.localStorage.setItem(CEREMONY_STORAGE_KEY, "played");
  } catch {
    /* storage unavailable — the ceremony simply plays every load */
  }
}

export const useBootCeremony = create<BootCeremonyState>((set, get) => ({
  phase: "idle",
  played: false,

  setPhase: (phase) => set({ phase }),

  prime: () => {
    if (get().phase !== "idle") return;
    if (hasPlayedBefore()) {
      /* an old friend — skip to the shell, mark nothing */
      set({ phase: "done", played: true });
      return;
    }
    markPlayed();
    set({ phase: "post", played: false });
  },

  replay: () => {
    markPlayed();
    set({ phase: "post", played: true });
  },

  dismiss: () => set({ phase: "done" }),
}));

/** Stage the ceremony from anywhere — the settings row calls the encore. */
export function replayBootCeremony() {
  useBootCeremony.getState().replay();
}
