/* ============================================================================
   FACES - live expression states & desynchronized timing
   ----------------------------------------------------------------------------
   Maps agent runtime presence/status to eight crisp, restrained facial states
   without changing any creature's underlying FaceSpec or seed identity.
   Every blink and breath duration/phase is deterministically salted per seed
   so a row of agents never blinks in lockstep.
   ========================================================================= */

import { layerHash } from "../avatar-layers/seed";

export interface AvatarExpressionMeta {
  readonly id: AvatarExpression;
  readonly label: string;
  readonly note: string;
  readonly statuses: readonly string[];
}

export const AVATAR_EXPRESSIONS = [
  {
    id: "idle",
    label: "Idle",
    note: "Calm blink and resting breath",
    statuses: ["idle"],
  },
  {
    id: "listening",
    label: "Listening",
    note: "Attentive eyes and subtle forward tilt",
    statuses: ["listening"],
  },
  {
    id: "thinking",
    label: "Thinking",
    note: "Upward-diagonal gaze sweep and brow tilt",
    statuses: ["thinking"],
  },
  {
    id: "working",
    label: "Working",
    note: "Focused narrowed eyes and steady rhythm",
    statuses: ["running", "working"],
  },
  {
    id: "waiting",
    label: "Waiting",
    note: "Raised brow asking for input",
    statuses: ["attention", "waiting"],
  },
  {
    id: "happy",
    label: "Happy",
    note: "Curved smile-eyes and soft settle",
    statuses: ["happy", "done"],
  },
  {
    id: "concerned",
    label: "Concerned",
    note: "Angled worried brows and slight droop",
    statuses: ["concerned", "error"],
  },
  {
    id: "sleeping",
    label: "Sleeping",
    note: "Closed curved eyelids and slow exhale",
    statuses: ["offline", "sleeping"],
  },
] as const;

export type AvatarExpression = (typeof AVATAR_EXPRESSIONS)[number]["id"];

const EXPRESSION_BY_ID: Readonly<Record<AvatarExpression, AvatarExpressionMeta>> = {
  idle: AVATAR_EXPRESSIONS[0],
  listening: AVATAR_EXPRESSIONS[1],
  thinking: AVATAR_EXPRESSIONS[2],
  working: AVATAR_EXPRESSIONS[3],
  waiting: AVATAR_EXPRESSIONS[4],
  happy: AVATAR_EXPRESSIONS[5],
  concerned: AVATAR_EXPRESSIONS[6],
  sleeping: AVATAR_EXPRESSIONS[7],
};

const STATUS_TO_EXPRESSION: Readonly<Record<string, AvatarExpression>> = {
  idle: "idle",
  available: "idle",
  queued: "idle",
  draft: "idle",
  listening: "listening",
  hearing: "listening",
  thinking: "thinking",
  pondering: "thinking",
  reasoning: "thinking",
  running: "working",
  working: "working",
  active: "working",
  in_progress: "working",
  building: "working",
  provisioning: "working",
  waking: "working",
  verifying: "working",
  attention: "waiting",
  waiting: "waiting",
  needs_attention: "waiting",
  needs_input: "waiting",
  changes_requested: "waiting",
  degraded: "waiting",
  rate_limited: "waiting",
  happy: "happy",
  done: "happy",
  completed: "happy",
  merged: "happy",
  approved: "happy",
  connected: "happy",
  success: "happy",
  concerned: "concerned",
  error: "concerned",
  failed: "concerned",
  blocked: "concerned",
  offline: "sleeping",
  sleeping: "sleeping",
  paused: "sleeping",
  stopped: "sleeping",
  disconnected: "sleeping",
  closed: "sleeping",
};

export function isAvatarExpression(value: string | undefined | null): value is AvatarExpression {
  return typeof value === "string" && Object.hasOwn(EXPRESSION_BY_ID, value);
}

/** Maps a runtime status/presence string to a live avatar expression. */
export function expressionFromPresence(status?: string | null): AvatarExpression {
  if (!status) return "idle";
  const key = status.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return STATUS_TO_EXPRESSION[key] ?? "idle";
}

export function expressionMeta(expression: AvatarExpression): AvatarExpressionMeta {
  return EXPRESSION_BY_ID[expression];
}

export interface BlinkTiming {
  /** Blink cycle period in ms (irregular across seeds: 4100..8790ms). */
  readonly blinkDurMs: number;
  /** Negative phase offset in ms so a row starts staggered on frame 1. */
  readonly blinkDelayMs: number;
  /** Roughly 1 in 4 agents gets an organic double-blink pattern. */
  readonly doubleBlink: boolean;
  /** Resting breath period in ms (3600..5990ms). */
  readonly breathDurMs: number;
  /** Negative phase offset in ms for breathing. */
  readonly breathDelayMs: number;
}

/**
 * Deterministic irregular blink & breath schedule derived from the avatar seed.
 * Uses distinct salted hashes so neighbouring seeds never lock in phase or rate.
 */
export function blinkTimingForSeed(seed: string): BlinkTiming {
  const safeSeed = seed || "agent-avatar";
  /* 470 distinct 10ms steps from 4.10s to 8.79s */
  const blinkDurMs = 4100 + (layerHash(safeSeed, "live-blink-dur") % 470) * 10;
  /* Spread initial phase across the full period so agents never start in sync */
  const blinkDelayMs = -((layerHash(safeSeed, "live-blink-phase") % (blinkDurMs / 10)) * 10);
  const doubleBlink = (layerHash(safeSeed, "live-blink-kind") & 3) === 0;
  /* 240 distinct 10ms steps from 3.60s to 5.99s */
  const breathDurMs = 3600 + (layerHash(safeSeed, "live-breath-dur") % 240) * 10;
  const breathDelayMs = -((layerHash(safeSeed, "live-breath-phase") % (breathDurMs / 10)) * 10);
  return {
    blinkDurMs,
    blinkDelayMs,
    doubleBlink,
    breathDurMs,
    breathDelayMs,
  };
}

const fmt = (v: number) => (Math.round(v * 10) / 10).toString();

/**
 * Replacement eye arcs for closed/smiling expressions (`happy`, `sleeping`).
 * Returns null for expressions that keep the creature's native eye geometry.
 */
export function expressionEyesMarkup(
  expression: AvatarExpression,
  ink: string,
  {
    cyclops = false,
    gap = 8.4,
    shadow = false,
  }: { cyclops?: boolean; gap?: number; shadow?: boolean } = {},
): string | null {
  if (expression !== "happy" && expression !== "sleeping") return null;
  const width = expression === "happy" ? 2.8 : 2.4;
  const d =
    expression === "happy"
      ? cyclops
        ? "M-7.2 2.4q7.2 -8.6 14.4 0"
        : `M${fmt(-gap - 4.4)} 2.6q4.4 -6.8 8.8 0M${fmt(gap - 4.4)} 2.6q4.4 -6.8 8.8 0`
      : cyclops
        ? "M-7.4 -0.6q7.4 5.4 14.8 0"
        : `M${fmt(-gap - 4.2)} -0.4q4.2 4.4 8.4 0M${fmt(gap - 4.2)} -0.4q4.2 4.4 8.4 0`;
  const base =
    `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${width}" ` +
    `stroke-linecap="round" stroke-linejoin="round"/>`;
  if (!shadow) return base;
  return (
    `<path d="${d}" transform="translate(0 1.2)" fill="none" stroke="#000" opacity=".28" ` +
    `stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>${base}`
  );
}

/**
 * Crisp local-space brow curves for active emotional states.
 * Rendered outside `[data-eyes]` so blinking never flattens the eyebrows.
 */
export function browsMarkup(
  expression: AvatarExpression,
  ink: string,
  {
    cyclops = false,
    gap = 8.4,
    y = -10.8,
    shadow = false,
  }: { cyclops?: boolean; gap?: number; y?: number; shadow?: boolean } = {},
): string {
  let d: string;
  switch (expression) {
    case "listening":
      d = cyclops
        ? `M-6 ${fmt(y - 2)}q6 -3.8 12 0`
        : `M${fmt(-gap - 3.6)} ${fmt(y - 1.2)}q3.6 -3.2 7.2 0M${fmt(gap - 3.6)} ${fmt(y - 1.2)}q3.6 -3.2 7.2 0`;
      break;
    case "thinking":
      /* asymmetric contemplative pair: left flatter & lower, right gently raised */
      d = cyclops
        ? `M-6.2 ${fmt(y + 0.6)}q6.4 -2.2 12.4 -3.2`
        : `M${fmt(-gap - 3.6)} ${fmt(y + 1.2)}q3.6 0.6 7.2 -0.6M${fmt(gap - 3.6)} ${fmt(y - 1.6)}q3.8 -3.4 7.6 -0.8`;
      break;
    case "working":
      /* crisp inward focus angle — calm determination, never angry */
      d = cyclops
        ? `M-6.2 ${fmt(y - 0.6)}L0 ${fmt(y + 1.2)}L6.2 ${fmt(y - 0.6)}`
        : `M${fmt(-gap - 3.6)} ${fmt(y - 0.4)}L${fmt(-gap + 3.8)} ${fmt(y + 1.7)}M${fmt(gap - 3.8)} ${fmt(y + 1.7)}L${fmt(gap + 3.6)} ${fmt(y - 0.4)}`;
      break;
    case "waiting":
      /* inquisitive raised right brow asking for input */
      d = cyclops
        ? `M-6 ${fmt(y)}q6 -4.6 12 -1.8`
        : `M${fmt(-gap - 3.4)} ${fmt(y + 0.4)}q3.4 -1.1 6.8 0M${fmt(gap - 3.6)} ${fmt(y - 1.9)}q3.8 -4 7.4 -0.4`;
      break;
    case "concerned":
      /* worried brows angled down toward the outer corners */
      d = cyclops
        ? `M-6.4 ${fmt(y + 2)}q6.4 -4.6 12.8 0`
        : `M${fmt(-gap - 3.8)} ${fmt(y + 1.8)}L${fmt(-gap + 3.2)} ${fmt(y - 1.6)}M${fmt(gap - 3.2)} ${fmt(y - 1.6)}L${fmt(gap + 3.8)} ${fmt(y + 1.8)}`;
      break;
    default:
      return "";
  }
  const strokeWidth = shadow ? 2.4 : 2.1;
  const base =
    `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${strokeWidth}" ` +
    `stroke-linecap="round" stroke-linejoin="round"/>`;
  if (!shadow) return `<g data-brows>${base}</g>`;
  return (
    `<g data-brows>` +
    `<path d="${d}" transform="translate(0 1.1)" fill="none" stroke="#000" opacity=".28" ` +
    `stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>` +
    base +
    `</g>`
  );
}

const PLUSH_EYES_OPEN = "<g data-eyes>";
const PLUSH_LID_RE = /<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"[^>]*fill="#F4EFE2"/g;
const G_TAG_RE = /<\/?g\b[^>]*>/g;

/** Finds the exact `[start, end)` span of a balanced `<g data-eyes>...</g>` block. */
function findBalancedEyesGroup(svg: string): { start: number; end: number; inner: string } | null {
  const start = svg.indexOf(PLUSH_EYES_OPEN);
  if (start < 0) return null;
  G_TAG_RE.lastIndex = start;
  let depth = 0;
  let tag: RegExpExecArray | null;
  while ((tag = G_TAG_RE.exec(svg)) !== null) {
    if (tag[0].startsWith("</g")) {
      depth -= 1;
      if (depth === 0) {
        const innerStart = start + PLUSH_EYES_OPEN.length;
        return {
          start,
          end: tag.index + tag[0].length,
          inner: svg.slice(innerStart, tag.index),
        };
      }
    } else if (!tag[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return null;
}

/**
 * Applies a live expression overlay to the SVG returned by `plushSvg()` without
 * modifying `avatar-layers/plush-layer.ts`. Leaves `"idle"` completely untouched.
 */
export function applyExpressionToPlushSvg(svg: string, expression: AvatarExpression): string {
  if (expression === "idle") return svg;
  const group = findBalancedEyesGroup(svg);
  if (!group) return svg;

  const lids = [...group.inner.matchAll(PLUSH_LID_RE)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    w: Number(m[3]),
    h: Number(m[4]),
  }));
  const top = lids.length > 0 ? Math.min(...lids.map((l) => l.y)) : -7;
  const gap =
    lids.length >= 2
      ? Math.max(6.2, Math.abs(lids[1]!.x + lids[1]!.w / 2 - (lids[0]!.x + lids[0]!.w / 2)) / 2)
      : 7.4;

  const replacedEyes = expressionEyesMarkup(expression, "#F4EFE2", { gap, shadow: true });
  if (replacedEyes) {
    return `${svg.slice(0, group.start)}<g data-eyes>${replacedEyes}</g>${svg.slice(group.end)}`;
  }

  const brows = browsMarkup(expression, "#F4EFE2", {
    gap,
    y: top - 4.1,
    shadow: true,
  });
  if (!brows) return svg;
  return `${svg.slice(0, group.end)}${brows}${svg.slice(group.end)}`;
}
