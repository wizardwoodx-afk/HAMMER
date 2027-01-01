/**
 * SelfImpulse OS — kernel/space
 *
 * The single most important type in the product. A Space is one of the two
 * sealed halves of a person's digital life:
 *
 *   'home' — the private life engine (journal, people, trips, health, money)
 *   'desk'  — the work execution engine (clients, documents, code, invoices)
 *
 * Product law #1: no agent reads the other space's memory, files, chats or
 * tools. Everything downstream (storage roots, encryption keys, tool
 * registries, session tokens, audit streams) is parameterised by Space, and
 * the wall (src/os/wall) makes cross-space access structurally impossible
 * rather than merely discouraged.
 */

export type Space = "home" | "desk";

export const SPACES: readonly Space[] = ["home", "desk"] as const;

export function isSpace(value: unknown): value is Space {
  return value === "home" || value === "desk";
}

/** The space a runtime, request or token is bound to; exactly one, ever. */
export interface SpaceBinding {
  readonly space: Space;
  readonly userId: string;
  readonly sessionId: string;
}

/**
 * SpaceContext — the ambient context every OS call receives. It is deliberately
 * tiny: identity (which human, which session) plus the single space. Tool
 * executors, memory reads, storage pools and model prompts all derive from it.
 */
export interface SpaceContext extends SpaceBinding {
  /** Monotonic call trace id for audit correlation. */
  readonly traceId: string;
}

/** Presentation identity for a space (drives theming + copy in both engines). */
export interface SpaceProfile {
  readonly space: Space;
  readonly label: string;
  readonly tagline: string;
  /** Tailwind-friendly accent hue for the space. */
  readonly accent: string;
  /** Glyph used in compact UI affordances (launcher, switcher). */
  readonly glyph: string;
  /** First-person one-line promise shown on the launcher door. */
  readonly promise: string;
}

export const SPACE_PROFILES: Record<Space, SpaceProfile> = {
  home: {
    space: "home",
    label: "Home",
    tagline: "Your private life engine",
    accent: "rose",
    glyph: "\u263A", /* ☺ */
    promise: "Calmer life. I keep the personal half — and it stays sealed from work.",
  },
  desk: {
    space: "desk",
    label: "Desk",
    tagline: "Your work execution engine",
    accent: "sky",
    glyph: "\u25C6", /* ◆ */
    promise: "Finished work. Direct, structured, verified — and blind to your personal life.",
  },
};

/** Opposite space helper (used by the wall to name what is being refused). */
export function otherSpace(space: Space): Space {
  return space === "home" ? "desk" : "home";
}
