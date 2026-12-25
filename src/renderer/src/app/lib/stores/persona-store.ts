"use client";

import { create } from "zustand";
import type { ModuleId } from "@/lib/types/selfimpulse";

/* ============================================================================
   SELFIMPULSE — Persona store
   One OS, many operators. The chosen persona re-weights what the company
   surfaces first: module order in the rail's sections, the home pulse's KPI
   order, the greeting's opening line. Nothing is removed — only what is
   closest changes. Persisted, switchable anytime, skippable forever.
   ========================================================================= */

const PERSONA_STORAGE_KEY = "selfimpulse.persona.v1";

/** How many custom personas one workspace may keep. */
export const CUSTOM_PERSONA_LIMIT = 8;

export const CUSTOM_PERSONA_ID_PREFIX = "custom:";

/** The four shipped personas keep their literal ids. */
export type BuiltinPersonaId = "founder" | "operator" | "finance" | "engineer";

/** Built-in ids, plus `custom:<slug>` for the operator's own personas. */
export type PersonaId = string;

export interface Persona {
  id: PersonaId;
  label: string;
  /** the word the greeting and the picker both use */
  tagline: string;
  /** what the operator's day actually looks like */
  day: string;
  /** modules floated to the top of their sections, in order */
  priority: ModuleId[];
  /** KPI ids surfaced first in the home pulse */
  kpiFocus: string[];
  /** the greeting's opening clause */
  greeting: string;
}

/* ============================================================================
   The four personas — four honest weights, one shared company.
   ========================================================================= */

export const PERSONAS: Persona[] = [
  {
    id: "founder",
    label: "Founder",
    tagline: "The whole company at a glance",
    day: "Board thinking, north-star metrics, the roadmap's shape",
    priority: ["home", "goals", "analytics", "roadmap", "sessions", "people"],
    kpiFocus: ["kpi-tokens-total", "kpi-calls", "kpi-tokens-in", "kpi-tokens-out"],
    greeting: "The company at a glance",
  },
  {
    id: "operator",
    label: "Operator",
    tagline: "The queues, running clean",
    day: "Inbox triage, support load, reviews waiting, today's meetings",
    priority: ["inbox", "support", "schedule", "review", "sessions", "activity"],
    kpiFocus: ["kpi-calls", "kpi-tokens-total", "kpi-tokens-out", "kpi-tokens-in"],
    greeting: "The queues, running clean",
  },
  {
    id: "finance",
    label: "Finance",
    tagline: "Spend, billed, and the ledger",
    day: "Spend curves, billing, what review still gates",
    priority: ["analytics", "billing", "review", "apps", "inbox", "goals"],
    kpiFocus: ["kpi-tokens-total", "kpi-tokens-out", "kpi-calls", "kpi-tokens-in"],
    greeting: "Spend, billed, and the ledger",
  },
  {
    id: "engineer",
    label: "Engineer",
    tagline: "The tools and the sessions that use them",
    day: "Agent sessions, connectors, computers, the drive's shape",
    priority: ["sessions", "agents", "apps", "connectors", "computer", "memory"],
    kpiFocus: ["kpi-tokens-in", "kpi-tokens-out", "kpi-calls", "kpi-tokens-total"],
    greeting: "The tools and the sessions that use them",
  },
];

export const PERSONA_BY_ID: Record<BuiltinPersonaId, Persona> = Object.fromEntries(
  PERSONAS.map((p) => [p.id, p]),
) as Record<BuiltinPersonaId, Persona>;

function isBuiltinId(id: string): id is BuiltinPersonaId {
  return PERSONAS.some((p) => p.id === id);
}

/* ============================================================================
   Custom personas — the operator's own, persisted beside the chosen id.
   They carry no invented weights: no module priorities, no KPI focus, and a
   greeting that is only what the operator wrote.
   ========================================================================= */

export type CustomPersonaErrorReason = "empty" | "duplicate" | "limit";

/** Thrown by `addCustomPersona`; `reason` is stable for the UI to map. */
export class CustomPersonaError extends Error {
  readonly reason: CustomPersonaErrorReason;

  constructor(reason: CustomPersonaErrorReason) {
    super(
      reason === "empty"
        ? "A persona needs a name."
        : reason === "duplicate"
          ? "A persona with that name already exists."
          : `Keep at most ${CUSTOM_PERSONA_LIMIT} custom personas.`,
    );
    this.name = "CustomPersonaError";
    this.reason = reason;
  }
}

const LABEL_MAX = 32;
const TAGLINE_MAX = 80;

function makeCustomPersona(id: string, label: string, tagline: string): Persona {
  return {
    id,
    label,
    tagline,
    /* nothing invented: the operator gave a name and maybe a line */
    day: "",
    priority: [],
    kpiFocus: [],
    greeting: tagline || label,
  };
}

function slugify(label: string): string {
  return label
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function uniqueCustomId(label: string, taken: Persona[]): string {
  const base = slugify(label) || "persona";
  let id = `${CUSTOM_PERSONA_ID_PREFIX}${base}`;
  let n = 2;
  while (taken.some((p) => p.id === id)) {
    id = `${CUSTOM_PERSONA_ID_PREFIX}${base}-${n}`;
    n += 1;
  }
  return id;
}

function labelTaken(label: string, custom: Persona[]): boolean {
  const folded = label.toLowerCase();
  return [...PERSONAS, ...custom].some((p) => p.label.toLowerCase() === folded);
}

/** Tolerant read of the persisted custom list: drop malformed entries,
    dedupe ids and labels, cap at the limit. */
function sanitizeCustom(raw: unknown): Persona[] {
  if (!Array.isArray(raw)) return [];
  const out: Persona[] = [];
  for (const entry of raw) {
    if (out.length >= CUSTOM_PERSONA_LIMIT) break;
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Partial<Persona>;
    if (
      typeof candidate.id !== "string" ||
      !/^custom:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(candidate.id)
    ) {
      continue;
    }
    if (typeof candidate.label !== "string") continue;
    const label = candidate.label.trim();
    if (label.length < 1 || label.length > LABEL_MAX) continue;
    if (out.some((p) => p.id === candidate.id)) continue;
    if (labelTaken(label, out)) continue;
    const tagline =
      typeof candidate.tagline === "string" ? candidate.tagline.trim().slice(0, TAGLINE_MAX) : "";
    out.push(makeCustomPersona(candidate.id, label, tagline));
  }
  return out;
}

/* ============================================================================
   Persistence
   ========================================================================= */

interface BootState {
  persona: PersonaId | null;
  pickerDismissed: boolean;
  custom: Persona[];
}

function loadPersona(): BootState {
  const empty: BootState = { persona: null, pickerDismissed: false, custom: [] };
  if (typeof window === "undefined") return empty;
  try {
    const raw = window.localStorage.getItem(PERSONA_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as {
      persona?: unknown;
      dismissed?: unknown;
      custom?: unknown;
    };
    const custom = sanitizeCustom(parsed.custom);
    const persona =
      typeof parsed.persona === "string" &&
      (isBuiltinId(parsed.persona) || custom.some((p) => p.id === parsed.persona))
        ? parsed.persona
        : null;
    return { persona, pickerDismissed: Boolean(parsed.dismissed) || persona !== null, custom };
  } catch {
    return empty;
  }
}

function persistPersona(persona: PersonaId | null, dismissed: boolean, custom: Persona[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      PERSONA_STORAGE_KEY,
      JSON.stringify({ persona, dismissed, custom }),
    );
  } catch {
    /* storage unavailable — the persona lives for the session only */
  }
}

/* ============================================================================
   Store
   ========================================================================= */

interface PersonaState {
  persona: PersonaId | null;
  /** false once the operator has seen the picker — it never nags again */
  pickerDismissed: boolean;
  /** the picker's stage, shared by every door that opens it */
  pickerOpen: boolean;
  /** the operator's own personas, in creation order */
  custom: Persona[];
  setPersona: (id: PersonaId | null) => void;
  /** returns the new id; throws a `CustomPersonaError` when it cannot */
  addCustomPersona: (input: { label: string; tagline?: string }) => PersonaId;
  removeCustomPersona: (id: PersonaId) => void;
  openPicker: () => void;
  setPickerOpen: (open: boolean) => void;
  dismissPicker: () => void;
}

const boot = loadPersona();

export const usePersona = create<PersonaState>((set, get) => ({
  persona: boot.persona,
  pickerDismissed: boot.pickerDismissed,
  pickerOpen: false,
  custom: boot.custom,

  setPersona: (id) => {
    const state = get();
    const resolved =
      id === null || isBuiltinId(id) || state.custom.some((p) => p.id === id) ? id : null;
    set({ persona: resolved, pickerDismissed: true, pickerOpen: false });
    persistPersona(resolved, true, state.custom);
  },

  addCustomPersona: ({ label, tagline }) => {
    const state = get();
    const cleanLabel = label.trim().slice(0, LABEL_MAX);
    if (!cleanLabel) throw new CustomPersonaError("empty");
    if (labelTaken(cleanLabel, state.custom)) throw new CustomPersonaError("duplicate");
    if (state.custom.length >= CUSTOM_PERSONA_LIMIT) throw new CustomPersonaError("limit");
    const id = uniqueCustomId(cleanLabel, state.custom);
    const persona = makeCustomPersona(
      id,
      cleanLabel,
      (tagline ?? "").trim().slice(0, TAGLINE_MAX),
    );
    const custom = [...state.custom, persona];
    set({ custom });
    persistPersona(state.persona, state.pickerDismissed, custom);
    return id;
  },

  removeCustomPersona: (id) => {
    const state = get();
    const custom = state.custom.filter((p) => p.id !== id);
    if (custom.length === state.custom.length) return;
    const persona = state.persona === id ? null : state.persona;
    set({ custom, persona });
    persistPersona(persona, state.pickerDismissed, custom);
  },

  openPicker: () => set({ pickerOpen: true }),
  setPickerOpen: (open) => set({ pickerOpen: open }),

  dismissPicker: () => {
    const state = get();
    set({ pickerDismissed: true, pickerOpen: false });
    persistPersona(state.persona, true, state.custom);
  },
}));

/** The resolved persona (or the founder's weights as the calm default).
    Custom ids read the store; an unknown id never crashes. */
export function activePersona(id: PersonaId | null): Persona {
  if (!id) return PERSONA_BY_ID.founder;
  const builtin = (PERSONA_BY_ID as Record<string, Persona | undefined>)[id];
  if (builtin) return builtin;
  const custom = usePersona.getState().custom.find((p) => p.id === id);
  return custom ?? PERSONA_BY_ID.founder;
}

/** Re-order a module list so the persona's priorities float, undisturbed. */
export function weightModules<T extends { id: ModuleId }>(items: T[], persona: Persona): T[] {
  const rank = new Map(persona.priority.map((id, i) => [id, i]));
  return [...items].sort((a, b) => {
    const ra = rank.has(a.id) ? (rank.get(a.id) as number) : persona.priority.length;
    const rb = rank.has(b.id) ? (rank.get(b.id) as number) : persona.priority.length;
    if (ra !== rb) return ra - rb;
    return 0;
  });
}

/** The plain-id variant — the sidebar's sections speak in ModuleId arrays. */
export function weightModuleIds(ids: ModuleId[], persona: Persona): ModuleId[] {
  const rank = new Map(persona.priority.map((id, i) => [id, i]));
  return [...ids].sort((a, b) => {
    const ra = rank.has(a) ? (rank.get(a) as number) : persona.priority.length;
    const rb = rank.has(b) ? (rank.get(b) as number) : persona.priority.length;
    if (ra !== rb) return ra - rb;
    return 0;
  });
}

/** Sort KPI cards so the persona's focus leads the pulse. */
export function weightKpis<T extends { id: string }>(items: T[], persona: Persona): T[] {
  const rank = new Map(persona.kpiFocus.map((id, i) => [id, i]));
  return [...items].sort((a, b) => {
    const ra = rank.has(a.id) ? (rank.get(a.id) as number) : persona.kpiFocus.length;
    const rb = rank.has(b.id) ? (rank.get(b.id) as number) : persona.kpiFocus.length;
    if (ra !== rb) return ra - rb;
    return 0;
  });
}
