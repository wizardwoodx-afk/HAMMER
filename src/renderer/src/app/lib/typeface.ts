/* ============================================================================
   The pair of typefaces the app is set in: a sans for work, a serif for
   titles. A pair is chosen whole; the two are picked to sit together.
   ========================================================================= */

import { create } from "zustand";

export interface Typeface {
  id: string;
  name: string;
  note: string;
  sans: string;
  serif: string;
  /** Titles in this serif need this much tightening. */
  tracking: string;
  weight: number;
}

export const TYPEFACES: readonly Typeface[] = [
  {
    id: "press",
    name: "Press",
    note: "Schibsted Grotesk, Newsreader",
    sans: '"Schibsted Grotesk SI"',
    serif: '"Newsreader Variable", "Newsreader"',
    tracking: "-0.022em",
    weight: 440,
  },
  {
    id: "atelier",
    name: "Work",
    note: "Onest, Bodoni Moda",
    sans: '"Onest SI"',
    serif: '"Bodoni Moda SI"',
    tracking: "-0.025em",
    weight: 480,
  },
  {
    id: "studio",
    name: "Studio",
    note: "Instrument Sans, Fraunces",
    sans: '"Instrument Sans SI"',
    serif: '"Fraunces SI"',
    tracking: "-0.028em",
    weight: 420,
  },
  {
    id: "classic",
    name: "Classic",
    note: "Manrope, Newsreader",
    sans: '"Manrope Variable", "Manrope"',
    serif: '"Newsreader Variable", "Newsreader"',
    tracking: "-0.02em",
    weight: 440,
  },
];

const KEY = "selfimpulse.typeface.v1";

export function savedTypeface(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (TYPEFACES.some((entry) => entry.id === saved)) return saved!;
  } catch {
    /* storage unavailable: the house pair stands */
  }
  return TYPEFACES[0]!.id;
}

export function applyTypeface(id: string): void {
  const pair = TYPEFACES.find((entry) => entry.id === id) ?? TYPEFACES[0]!;
  const root = document.documentElement;
  root.style.setProperty("--font-ui", `${pair.sans}, system-ui, sans-serif`);
  root.style.setProperty("--font-display", `${pair.serif}, Georgia, serif`);
  root.style.setProperty("--display-tracking", pair.tracking);
  root.style.setProperty("--display-weight", String(pair.weight));
  root.dataset.type = pair.id;
}

interface TypefaceState {
  id: string;
  choose: (id: string) => void;
}

export const useTypeface = create<TypefaceState>((set) => ({
  id: savedTypeface(),
  choose: (id) => {
    applyTypeface(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      /* it still applies for this session */
    }
    set({ id });
  },
}));
