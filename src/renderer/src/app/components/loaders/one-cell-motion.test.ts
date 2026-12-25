import { describe, expect, it } from "vitest";
import {
  ONE_CELL_SEQUENCES,
  ONE_CELL_SEQUENCE_IDS,
  effectiveElapsed,
  oneCellFrameAt,
  restingFrame,
  type OneCellSequence,
} from "./one-cell-motion";

/* clean numbers so the pacing math is exact */
const SEQ: OneCellSequence = {
  id: "drift",
  label: "Test",
  frames: [
    { alpha: 1, scale: 1 },
    { alpha: 0.5, scale: 0.9 },
    { alpha: 0.2, scale: 0.8 },
  ],
  frameMs: 100,
  introMs: 0,
  introFactor: 1,
  slowAfterMs: 1000,
  slowFactor: 2,
};

describe("oneCellFrameAt", () => {
  it("starts on the first frame for zero, negative or non-finite time", () => {
    for (const at of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(oneCellFrameAt(SEQ, at)).toEqual({ index: 0, frame: SEQ.frames[0] });
    }
  });

  it("walks the frames and wraps", () => {
    expect(oneCellFrameAt(SEQ, 99).index).toBe(0);
    expect(oneCellFrameAt(SEQ, 100).index).toBe(1);
    expect(oneCellFrameAt(SEQ, 250).index).toBe(2);
    expect(oneCellFrameAt(SEQ, 300).index).toBe(0);
  });

  it("honours a frameMs override only when it is a positive number", () => {
    expect(oneCellFrameAt(SEQ, 100, { frameMs: 50 }).index).toBe(2);
    expect(oneCellFrameAt(SEQ, 100, { frameMs: 0 }).index).toBe(1);
    expect(oneCellFrameAt(SEQ, 100, { frameMs: Number.NaN }).index).toBe(1);
  });

  it("never runs off the end of a sequence", () => {
    for (const id of ONE_CELL_SEQUENCE_IDS) {
      const sequence = ONE_CELL_SEQUENCES[id];
      for (const at of [0, 400, 31_000, 3_600_000]) {
        const { frame } = oneCellFrameAt(sequence, at);
        expect(sequence.frames).toContain(frame);
      }
    }
  });
});

describe("effectiveElapsed", () => {
  it("runs the intro slower than the base pace", () => {
    const intro: OneCellSequence = { ...SEQ, introMs: 400, introFactor: 2 };
    expect(effectiveElapsed(intro, 0)).toBe(0);
    expect(effectiveElapsed(intro, 400)).toBeCloseTo(200);
    expect(effectiveElapsed(intro, 500)).toBeCloseTo(300);
  });

  it("eases down after the long-run threshold", () => {
    expect(effectiveElapsed(SEQ, 1000)).toBeCloseTo(1000);
    expect(effectiveElapsed(SEQ, 1100) - effectiveElapsed(SEQ, 1000)).toBeCloseTo(50);
  });

  it("is monotonic and total in elapsed time", () => {
    let previous = 0;
    for (let at = 0; at <= 40_000; at += 137) {
      const value = effectiveElapsed(ONE_CELL_SEQUENCES.kindle, at);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
    expect(effectiveElapsed(SEQ, -1)).toBe(0);
    expect(effectiveElapsed(SEQ, Number.NaN)).toBe(0);
  });
});

describe("restingFrame", () => {
  it("is the sequence's most visible frame", () => {
    expect(restingFrame(SEQ)).toEqual({ alpha: 1, scale: 1 });
    expect(restingFrame(ONE_CELL_SEQUENCES.settle).alpha).toBe(
      Math.max(...ONE_CELL_SEQUENCES.settle.frames.map((frame) => frame.alpha)),
    );
  });
});
