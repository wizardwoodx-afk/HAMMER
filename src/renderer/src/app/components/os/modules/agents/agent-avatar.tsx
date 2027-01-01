"use client";

/* ============================================================================
   AGENTS module - the agent avatar
   ----------------------------------------------------------------------------
   The module's identity mark. The face is a stack of layers grown from one
   seed (an agent id or name), so two agents almost never look alike:
     - the silhouette and body come from the workspace's procedural creature
       renderer in app/components/blobatar;
     - the palette is one of the twelve mineral colours - a stored colour pins
       it, otherwise the seed picks;
     - the coat is drawn strand by strand over that body and lit from the
       upper left, with two bone eyes set into it (see avatar-layers/).
   Every layer is deterministic from the same seed, and each layer hashes the
   seed with its own salt, so agreeing on one layer never forces agreement on
   the rest. The same agent id always draws the same creature.

   The frame, the size scale and the presence dot are the one avatar primitive
   in os/primitives: this file draws the face and hands it over as the `face`
   density. Sizes are that primitive's rungs - 18 inline, 24 rail/header,
   30 row, 44 identity panel, 64 card, 104 tile, 148 portrait - and a number
   snaps to the nearest rung. Purely presentational (the name always sits
   beside it in a row); `label` turns it into a named image for the places it
   stands alone.
   ========================================================================= */

import { drawFace } from "./faces/draw";
import {
  AVATAR_EXPRESSIONS,
  applyExpressionToPlushSvg,
  blinkTimingForSeed,
  expressionFromPresence,
  expressionMeta,
  type AvatarExpression,
  type AvatarExpressionMeta,
} from "./faces/expressions";
import { useStoredFace } from "./faces/face-store";
import { trackGaze } from "./faces/gaze-track";
import { readFace, writeFace } from "./faces/spec";
import { useEffect, useId, useMemo, useRef, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import {
  AGENT_AVATAR_SIZE,
  AgentAvatar as AvatarPrimitive,
  agentAvatarPixels,
  avatarStatusDotSize,
  type AgentAvatarSize,
} from "@/components/os/primitives";
import { avatarColour, avatarShape, blobShapeForShape } from "./agent-avatar-data";
import { layeredLook } from "./avatar-layers/layered-look";
import { coatCutAt, plushSvg, type AvatarGaze } from "./avatar-layers/plush-layer";
import { blobatar } from "../../../blobatar/blob";
import "./agents.css";
import "./faces/expressions.css";

export {
  AVATAR_EXPRESSIONS,
  expressionFromPresence,
  expressionMeta,
  type AvatarExpression,
  type AvatarExpressionMeta,
};

/* One scale for the whole app (os/primitives): the rungs in px, smallest
   first. The module re-exports them so callers keep one import. */
export const AGENT_AVATAR_SIZES = [
  AGENT_AVATAR_SIZE.xs,
  AGENT_AVATAR_SIZE.sm,
  AGENT_AVATAR_SIZE.md,
  AGENT_AVATAR_SIZE.lg,
  AGENT_AVATAR_SIZE.xl,
  AGENT_AVATAR_SIZE["2xl"],
  AGENT_AVATAR_SIZE["3xl"],
] as const;

export { avatarStatusDotSize };

/** The status dot's four states: idle, running, offline, needs attention. */
export type AgentPresence = "idle" | "running" | "offline" | "attention";

const PRESENCE_WORD: Record<AgentPresence, string> = {
  idle: "idle",
  running: "running",
  offline: "offline",
  attention: "needs attention",
};

/** The spoken status word (for a row's screen-reader line). */
export function presenceWord(presence: AgentPresence): string {
  return PRESENCE_WORD[presence];
}

/**
 * The face's deterministic seed. An agent id (or name) is the intended
 * source; the shape/colour fallback only keeps avatars with neither apart.
 */
export function avatarSeed(shape?: string, colour?: string, seed?: string): string {
  if (seed !== undefined) return seed;
  if (shape !== undefined && colour !== undefined) return `agent-avatar:${shape}:${colour}`;
  if (shape !== undefined) return `agent-avatar:${shape}`;
  if (colour !== undefined) return `agent-avatar:${colour}`;
  return "agent-avatar";
}

export interface AgentAvatarProps {
  /** One of AVATAR_SHAPES' ids; omitted leaves the shape to the seed. */
  shape?: string;
  /** One of AVATAR_COLOURS' ids; omitted leaves the colour to the seed. */
  colour?: string;
  /** One rung of the shared avatar scale; a legacy number snaps to the nearest. */
  size?: AgentAvatarSize;
  status?: AgentPresence;
  /** Accessible name; omitted means decorative (aria-hidden). */
  label?: string;
  className?: string;
  /** Ring colour around the status dot - defaults to the app background. */
  statusRingClassName?: string;
  /** Deterministic face seed (an agent id or name). */
  seed?: string;
  /** Which way it looks. Off to one side unless it is meant to face you;
      "track" faces you and follows the cursor (sidebar and cast faces). */
  gaze?: AvatarGaze;
  /** A whole face to wear (see faces/spec); otherwise the one stored for `seed`. */
  face?: string;
  /** Live facial expression override; omitted derives cleanly from `status`. */
  expression?: AvatarExpression;
}

/* A coat is a thousand strands, and the same few agents are drawn on every
   screen: each one is combed once and kept, with its fill id left open. */
const OPEN_ID = "agent-coat";
const combed = new Map<string, string | null>();

function coat(key: string, draw: () => string | null): string | null {
  const kept = combed.get(key);
  if (kept !== undefined) return kept;
  const drawn = draw();
  /* the create page draws a new face for every letter typed */
  if (combed.size > 420) combed.delete(combed.keys().next().value!);
  combed.set(key, drawn);
  return drawn;
}

export function AgentAvatar({
  shape,
  colour,
  size = "md",
  status,
  label,
  className,
  statusRingClassName = "ring-background",
  seed,
  gaze = "aside",
  face,
  expression,
}: AgentAvatarProps) {
  const stored = useStoredFace(seed);
  const faceRef = useRef<HTMLSpanElement>(null);
  /* a tracking gaze registers its face span with the shared loop; the loop
     writes --gx/--gy and agents.css steers the pupils (and tilts the head) */
  useEffect(() => {
    if (gaze !== "track" || !faceRef.current) return;
    return trackGaze(faceRef.current);
  }, [gaze]);
  const worn = face ?? stored;
  const spec = useMemo(() => readFace(worn), [worn]);
  const colourDef = colour ? avatarColour(colour) : undefined;
  const shapeDef = shape ? avatarShape(shape) : undefined;
  const shapeId = shapeDef?.id;
  const colourId = colourDef?.id;
  const px = agentAvatarPixels(size);

  const baseSeed = avatarSeed(shapeId, colourId, seed);
  const look = useMemo(() => layeredLook(baseSeed, colourDef), [baseSeed, colourDef]);
  const liveExpression: AvatarExpression = expression ?? expressionFromPresence(status);
  const liveMeta = expressionMeta(liveExpression);
  const timing = useMemo(() => blinkTimingForSeed(baseSeed), [baseSeed]);
  const faceStyle = useMemo(
    () =>
      ({
        "--blink-dur": `${timing.blinkDurMs}ms`,
        "--blink-delay": `${timing.blinkDelayMs}ms`,
        "--breath-dur": `${timing.breathDurMs}ms`,
        "--breath-delay": `${timing.breathDelayMs}ms`,
      }) as CSSProperties,
    [timing],
  );

  /* a fill id of its own: two faces of one colour on a page must not share */
  const faceId = useId().replace(/[^\w-]/g, "");

  const cut = coatCutAt(px);
  const svg = useMemo(() => {
    if (spec) {
      const exprKey = liveExpression === "idle" ? "" : `|${liveExpression}`;
      const drawn = coat(`${writeFace(spec)}|${gaze}|${cut}${exprKey}`, () =>
        drawFace(spec, OPEN_ID, { gaze, cut, expression: liveExpression }),
      );
      return drawn?.replaceAll(OPEN_ID, `agent-face-${faceId}`) ?? null;
    }
    const exprKey = liveExpression === "idle" ? "" : `|${liveExpression}`;
    const key = [baseSeed, look.palette.hex, shapeId ?? "", gaze, cut].join("|") + exprKey;
    const markup = coat(key, () => {
      try {
        /* the renderer gives the outline; colour, coat and eyes are ours, so
           the colour a person picked is the colour drawn */
        const outline = blobatar(baseSeed, {
          hue: look.hue,
          background: false,
          contrast: false,
          paint: `url(#${OPEN_ID})`,
          expression: { ...look.expression.expression, tint: undefined },
          ...(shapeId !== undefined ? { traits: { shape: blobShapeForShape(shapeId) } } : {}),
        });
        const plush = plushSvg(outline, look.palette.hex, baseSeed, OPEN_ID, { gaze, cut });
        return plush ? applyExpressionToPlushSvg(plush, liveExpression) : null;
      } catch {
        return null;
      }
    });
    return markup?.replaceAll(OPEN_ID, `agent-face-${faceId}`) ?? null;
  }, [spec, baseSeed, look, shapeId, faceId, gaze, cut, liveExpression]);

  return (
    <AvatarPrimitive
      variant="face"
      size={size}
      status={status}
      statusRingClassName={statusRingClassName}
      statusClassName={status === "running" ? "agent-presence-glow" : undefined}
      label={label}
      carry={seed ? `face:${seed}` : undefined}
      className={cn(px >= 56 && "agent-avatar-large", className)}
      faceMeta={{ expression: look.expression.id }}
    >
      {svg ? (
        <span
          ref={faceRef}
          data-avatar-face
          data-gaze-track={gaze === "track" ? "" : undefined}
          data-expression={liveExpression}
          data-expression-label={liveMeta.label}
          data-expression-explicit={expression ? "true" : undefined}
          data-blink={timing.doubleBlink ? "double" : "single"}
          style={faceStyle}
          className="pointer-events-none relative block size-full [&>svg]:block [&>svg]:size-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <span
          data-avatar-fallback
          data-expression={liveExpression}
          data-expression-label={liveMeta.label}
          className={cn("block size-full rounded-full", !colourDef && "bg-secondary")}
          style={colourDef ? { backgroundColor: colourDef.hex } : undefined}
        />
      )}
    </AvatarPrimitive>
  );
}
