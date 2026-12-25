/* ============================================================================
   AGENTS module - the avatar vocabulary
   ----------------------------------------------------------------------------
   The one data file behind AgentAvatar: twelve mineral colours and eight
   silhouettes. Every consumer (rail cards, the settings identity, the
   creation preview, the workforce board) reads from here, so one colour or
   shape can only ever mean one thing.

   The face itself is the procedural creature renderer. A colour pins its hue
   and a silhouette pins its shape band; the seed (the agent id or name) drives
   everything else, so two agents with the same colour and shape still look
   different. The hex values below are the module's only raw colours;
   component files reference the entries, never a literal. Each colour also
   carries its HSL hue so a registry hue (the coworker avatar's stored
   degrees) can resolve to the nearest mineral tone arithmetically.
   ========================================================================= */

import type { TeammateAvatarGlyph } from "@shared/types";

export interface AvatarColourDef {
  id: string;
  label: string;
  /** Swatch fill. Data only - components read the entry, never a literal. */
  hex: string;
  /** The colour's HSL hue in degrees (0-359), for nearest-hue resolution. */
  hue: number;
}

/** The twelve mineral colours, in palette order. No yellow, no gold. */
export const AVATAR_COLOURS = [
  { id: "coral", label: "Coral", hex: "#E4574D", hue: 4 },
  { id: "rose", label: "Rose", hex: "#E86A92", hue: 340 },
  { id: "plum", label: "Plum", hex: "#B8568A", hue: 327 },
  { id: "violet", label: "Violet", hex: "#7C6BD9", hue: 249 },
  { id: "iris", label: "Iris", hex: "#4A7DE0", hue: 219 },
  { id: "lagoon", label: "Lagoon", hex: "#2FA8C9", hue: 195 },
  { id: "mineral", label: "Mineral", hex: "#159A8C", hue: 174 },
  { id: "fern", label: "Fern", hex: "#3FA46A", hue: 145 },
  { id: "moss", label: "Moss", hex: "#7FA653", hue: 84 },
  { id: "clay", label: "Clay", hex: "#B07A5B", hue: 21 },
  { id: "slate", label: "Slate", hex: "#6B7A8F", hue: 218 },
  { id: "stone", label: "Stone", hex: "#9AA3A0", hue: 165 },
] as const satisfies readonly AvatarColourDef[];

export type AvatarColourDefId = (typeof AVATAR_COLOURS)[number]["id"];

export interface AvatarShapeDef {
  id: string;
  label: string;
  /**
   * The face renderer's shape-band position in [0, 1) for this silhouette.
   * The band table is the renderer's own vocabulary; these sit in the middle
   * of a band so they never drift onto a neighbour.
   */
  blobShape: number;
}

/** The eight silhouettes, each pinned to one face-renderer band. */
export const AVATAR_SHAPES = [
  { id: "pebble", label: "Pebble", blobShape: 0.35 },
  { id: "squircle", label: "Squircle", blobShape: 0.54 },
  { id: "orb", label: "Orb", blobShape: 0.11 },
  { id: "hex", label: "Hex", blobShape: 0.9325 },
  { id: "shield", label: "Shield", blobShape: 0.99 },
  { id: "petal", label: "Petal", blobShape: 0.965 },
  { id: "capsule", label: "Capsule", blobShape: 0.65 },
  { id: "drop", label: "Drop", blobShape: 0.8875 },
] as const satisfies readonly AvatarShapeDef[];

export type AvatarShapeDefId = (typeof AVATAR_SHAPES)[number]["id"];

/* ————————————————————————————————————————————————————————
   Lookups and deterministic mapping from real registry facts
   ———————————————————————————————————————————————————————— */

/** One colour by id, falling back to the first entry (never undefined). */
export function avatarColour(id: string): AvatarColourDef {
  return AVATAR_COLOURS.find((entry) => entry.id === id) ?? AVATAR_COLOURS[0];
}

/** One shape by id, falling back to the first entry (never undefined). */
export function avatarShape(id: string): AvatarShapeDef {
  return AVATAR_SHAPES.find((entry) => entry.id === id) ?? AVATAR_SHAPES[0];
}

/** The face renderer's shape-band position for a silhouette id. */
export function blobShapeForShape(id: string): number {
  return avatarShape(id).blobShape;
}

/** The palette entry at a rotating index (agent accent indexes, counters). */
export function colourAtIndex(index: number): AvatarColourDef {
  const length = AVATAR_COLOURS.length;
  const at = ((Math.trunc(index) % length) + length) % length;
  return AVATAR_COLOURS[at] ?? AVATAR_COLOURS[0];
}

/** The mineral colour closest to a hue in degrees (circular distance). */
export function nearestColourToHue(hue: number): AvatarColourDef {
  const normalized = ((hue % 360) + 360) % 360;
  let best: AvatarColourDef = AVATAR_COLOURS[0];
  let bestDistance = 360;
  for (const entry of AVATAR_COLOURS) {
    const raw = Math.abs(entry.hue - normalized);
    const distance = Math.min(raw, 360 - raw);
    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * The mineral tone for a stored registry hue. The registry's eight hues are
 * eight distinct identities, so they map by a fixed table onto eight distinct
 * mineral colours - nearest-hue alone would collapse neighbours (18 and 43
 * both land on Clay). Any other hue falls back to the nearest colour.
 */
const REGISTRY_HUE_COLOURS: Readonly<Record<number, string>> = {
  18: "coral",
  43: "clay",
  92: "moss",
  152: "fern",
  186: "mineral",
  210: "iris",
  258: "violet",
  330: "rose",
};

export function colourForRegistryHue(hue: number): AvatarColourDef {
  const mapped = REGISTRY_HUE_COLOURS[hue];
  return mapped ? avatarColour(mapped) : nearestColourToHue(hue);
}

/**
 * The face seed for a typed agent name: NFC, trimmed, inner whitespace
 * collapsed and lowercased, so the same name always grows the same face and
 * one letter change moves it. An empty name keeps a stable placeholder.
 */
export function agentNameSeed(name: string): string {
  const normalized = name
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  return normalized.length > 0 ? normalized : "unnamed-agent";
}

/**
 * FNV-1a over a string, as an unsigned 32-bit integer. The one hash every
 * seed-driven choice shares (this module's silhouettes, the layered avatar's
 * palette, expression and accessories), so two places deriving from the same
 * seed agree by construction.
 */
export function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * A stable shape for a string seed (an agent id): the same agent always wears
 * the same silhouette. FNV-1a, folded over the eight shapes.
 */
export function shapeForSeed(seed: string): AvatarShapeDefId {
  const at = fnv1a(seed) % AVATAR_SHAPES.length;
  return (AVATAR_SHAPES[at] ?? AVATAR_SHAPES[0]).id;
}

/**
 * The ceramic silhouette for a stored coworker glyph. The registry's six
 * faces map onto six of the eight shapes; the two extra shapes (shield, drop)
 * stay reachable through the id seed for agents without a stored glyph.
 */
const GLYPH_SHAPES: Record<TeammateAvatarGlyph, AvatarShapeDefId> = {
  round: "orb",
  organic: "pebble",
  boxy: "squircle",
  nub: "capsule",
  hexagon: "hex",
  sun: "petal",
};

export function shapeForGlyph(glyph: TeammateAvatarGlyph): AvatarShapeDefId {
  return GLYPH_SHAPES[glyph] ?? "orb";
}

/* ————————————————————————————————————————————————————————
   Creation starter ideas (retained vocabulary)
   ------------------------------------------------------------------
   The create page shows these under its form. Each one fills a draft (name,
   purpose, colour hue, body) inside the real stored vocabulary and creates
   nothing by itself.
   ———————————————————————————————————————————————————————— */
