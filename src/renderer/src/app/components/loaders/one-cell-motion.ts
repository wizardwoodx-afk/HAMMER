"use client";

/* ============================================================================
   ONE-CELL MOTION — a single cell's frame sequence, with pacing that ages
   ----------------------------------------------------------------------------
   The smallest honest "something is happening" mark: one cell that changes
   alpha and scale in place instead of many elements orbiting. Each sequence
   is data - frames, a base frame time, a slower first cycle (the intro, so an
   arrival reads as an arrival), and a long-run slow-down after half a minute
   (activity should calm down, not race forever).

   `oneCellFrameAt` maps elapsed milliseconds onto the current frame. It is a
   pure function: the same elapsed time always yields the same frame, which is
   what lets the shared clock drive many loaders from one timeline.
   ========================================================================= */

export interface OneCellFrame {
  /** Opacity of the cell, 0..1. */
  alpha: number;
  /** Scale of the cell, around 1. */
  scale: number;
}

export type OneCellSequenceId = "drift" | "kindle" | "settle";

export interface OneCellSequence {
  id: OneCellSequenceId;
  /** Human name for the specimen shelf. */
  label: string;
  frames: readonly OneCellFrame[];
  /** Time one frame holds, in ms, at normal pace. */
  frameMs: number;
  /** The first stretch runs slower so the loop's start is visible. */
  introMs: number;
  /** Pace multiplier during the intro (> 1 = slower). */
  introFactor: number;
  /** After this much elapsed time the loop eases down. */
  slowAfterMs: number;
  /** Pace multiplier after slowAfterMs (> 1 = slower). */
  slowFactor: number;
}

function sequence(
  id: OneCellSequenceId,
  label: string,
  frameMs: number,
  frames: readonly OneCellFrame[],
): OneCellSequence {
  return {
    id,
    label,
    frames,
    frameMs,
    introMs: frameMs * frames.length * 2,
    introFactor: 1.6,
    slowAfterMs: 30_000,
    slowFactor: 1.8,
  };
}

export const ONE_CELL_SEQUENCES: Readonly<Record<OneCellSequenceId, OneCellSequence>> = {
  drift: sequence("drift", "Drift", 150, [
    { alpha: 0.28, scale: 0.82 },
    { alpha: 0.55, scale: 0.95 },
    { alpha: 0.85, scale: 1.08 },
    { alpha: 0.55, scale: 0.95 },
    { alpha: 0.34, scale: 0.86 },
  ]),
  kindle: sequence("kindle", "Kindle", 130, [
    { alpha: 0.2, scale: 0.7 },
    { alpha: 0.45, scale: 0.8 },
    { alpha: 0.8, scale: 0.95 },
    { alpha: 1, scale: 1.12 },
    { alpha: 0.8, scale: 0.95 },
    { alpha: 0.45, scale: 0.8 },
  ]),
  settle: sequence("settle", "Settle", 210, [
    { alpha: 0.9, scale: 1.1 },
    { alpha: 0.6, scale: 0.95 },
    { alpha: 0.35, scale: 0.8 },
    { alpha: 0.6, scale: 0.95 },
  ]),
};

export const ONE_CELL_SEQUENCE_IDS = Object.keys(ONE_CELL_SEQUENCES) as OneCellSequenceId[];

/** The frame a still loader rests on: the sequence's most visible one. */
export function restingFrame(sequence: OneCellSequence): OneCellFrame {
  const first = sequence.frames[0] ?? { alpha: 1, scale: 1 };
  return sequence.frames.reduce(
    (best, frame) => (frame.alpha > best.alpha ? frame : best),
    first,
  );
}

/**
 * Elapsed time with the intro and the long-run slow-down folded in, so frame
 * lookup is a single division. Monotonic in `elapsedMs`; negative, NaN and
 * infinite inputs resolve to 0.
 */
export function effectiveElapsed(sequence: OneCellSequence, elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const introMs = Math.max(0, sequence.introMs);
  const introFactor = sequence.introFactor > 0 ? sequence.introFactor : 1;
  const slowAfterMs = Math.max(introMs, sequence.slowAfterMs);
  const slowFactor = sequence.slowFactor > 0 ? sequence.slowFactor : 1;
  if (elapsedMs <= introMs) return elapsedMs / introFactor;
  const afterIntro = introMs / introFactor + (elapsedMs - introMs);
  if (elapsedMs <= slowAfterMs) return afterIntro;
  return afterIntro + (elapsedMs - slowAfterMs) / slowFactor - (elapsedMs - slowAfterMs);
}

export interface OneCellFrameAt {
  /** Index into the sequence's frames. */
  index: number;
  frame: OneCellFrame;
}

/**
 * The frame `elapsedMs` falls on. `frameMs` overrides the sequence's own frame
 * time (the speed control); a non-positive override keeps the sequence's.
 */
export function oneCellFrameAt(
  sequence: OneCellSequence,
  elapsedMs: number,
  opts?: { frameMs?: number },
): OneCellFrameAt {
  const first = sequence.frames[0] ?? { alpha: 1, scale: 1 };
  const count = sequence.frames.length;
  const frameMs =
    opts?.frameMs !== undefined && Number.isFinite(opts.frameMs) && opts.frameMs > 0
      ? opts.frameMs
      : sequence.frameMs;
  if (count === 0 || !Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return { index: 0, frame: first };
  }
  const index = Math.floor(effectiveElapsed(sequence, elapsedMs) / frameMs) % count;
  return { index, frame: sequence.frames[index] ?? first };
}
