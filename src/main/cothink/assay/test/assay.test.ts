import { describe, expect, it } from "vitest";
import {
  ASSAY_TEMPLATES,
  ASSAY_WINDOWS,
  AssayFramework,
  ExperimentState,
  TEMPLATE_STARTERS,
  TEMPLATE_VERDICTS,
  WINDOW_CLOSED,
  WINDOW_ENOUGH,
  templatesByDomain,
} from "@co-think/assay";

const T0 = Date.parse("2026-11-19T09:00:00.000Z");
const DAY = 86_400_000;

describe("experiment lifecycle", () => {
  it("runs, measures, reviews, and keeps a change that beats its baseline", () => {
    const assay = new AssayFramework({ now: T0 });
    const experiment = assay.start("shorter digest", "20 to 10 lines", true, "read-to-end", 10, 14, T0);
    expect(experiment).not.toBeNull();
    expect(experiment!.state).toBe(ExperimentState.Running);
    expect(experiment!.reversible).toBe(true);
    expect(assay.byState(ExperimentState.Running)).toHaveLength(1);
    expect(assay.currentTime()).toBe(T0);

    assay.sample(experiment!.id, 12, "first", T0 + 1);
    assay.sample(experiment!.id, 14, "second", T0 + 2);
    expect(assay.get(experiment!.id)!.state).toBe(ExperimentState.Measuring);
    expect(assay.get(experiment!.id)!.samples.map((s) => s.value)).toEqual([12, 14]);

    const review = assay.review(experiment!.id, 2)!;
    expect(review.mean).toBe(13);
    expect(review.deltaFromBaseline).toBe(3);
    expect(review.enoughSamples).toBe(true);
    expect(review.recommendation).toBe("keep");

    expect(assay.keep(experiment!.id, "gain held", T0 + 3)).toBe(true);
    expect(assay.get(experiment!.id)!.state).toBe(ExperimentState.Decided);
    expect(assay.get(experiment!.id)!.verdict).toBe("kept");
    expect(assay.get(experiment!.id)!.rationale).toBe("gain held");
    expect(assay.diagnostics()).toEqual({
      experiments: 1,
      running: 0,
      decided: 1,
      rolledBack: 0,
      kept: 1,
    });
  });

  it("refuses to start an irreversible change and writes no log", () => {
    const assay = new AssayFramework();
    expect(assay.start("rewrite", "drop the table", false, "errors", 5, 14, T0)).toBeNull();
    expect(assay.allLog()).toHaveLength(0);
    expect(assay.diagnostics().experiments).toBe(0);
  });

  it("rolls a change back when the measured mean falls below baseline", () => {
    const assay = new AssayFramework();
    const experiment = assay.start("nudge sooner", "send at 8am", true, "open-rate", 0.5, 14, T0)!;
    assay.sample(experiment.id, 0.4, "week one", T0 + DAY);
    assay.sample(experiment.id, 0.3, "week two", T0 + 2 * DAY);

    const review = assay.review(experiment.id, 2)!;
    expect(review.deltaFromBaseline).toBeLessThan(0);
    expect(review.recommendation).toBe("rollback");
    expect(review.reason).toContain("roll it back");

    expect(assay.rollback(experiment.id, "open-rate fell", T0 + 3 * DAY)).toBe(true);
    expect(assay.get(experiment.id)!.verdict).toBe("rolled-back");
    expect(assay.byState(ExperimentState.Decided)).toHaveLength(1);
    expect(assay.diagnostics().rolledBack).toBe(1);
    expect(assay.allLog().map((entry) => entry.kind)).toEqual(["started", "sample", "sample", "rolled-back"]);
    expect(assay.sample(experiment.id, 0.9, "late", T0 + 4 * DAY)).toBeNull();
  });

  it("recommends extending when there are too few samples", () => {
    const assay = new AssayFramework();
    const experiment = assay.start("longer window", "hold cadence", true, "streak", 4, 14, T0)!;
    assay.sample(experiment.id, 5, "one reading", T0 + DAY);
    const review = assay.review(experiment.id, 3)!;
    expect(review.sampleCount).toBe(1);
    expect(review.enoughSamples).toBe(false);
    expect(review.recommendation).toBe("extend");
    expect(review.reason).toContain("1 of 3");
  });

  it("handles unknown ids and empty windows without throwing", () => {
    const assay = new AssayFramework();
    expect(assay.review("missing", 2)).toBeNull();
    expect(assay.decide("missing", "kept", "no", T0)).toBe(false);
    expect(assay.sample("missing", 1, "no", T0)).toBeNull();
    expect(assay.get("missing")).toBeUndefined();
    const experiment = assay.start("no samples yet", "a change", true, "x", 1, 5, T0)!;
    expect(assay.review(experiment.id, 1)).toBeNull();
  });

  it("keeps one assay log across multiple experiments in order", () => {
    const assay = new AssayFramework();
    const a = assay.start("a", "change a", true, "m", 1, 5, T0)!;
    const b = assay.start("b", "change b", true, "m", 1, 5, T0 + 1)!;
    assay.sample(a.id, 2, "a1", T0 + 2);
    assay.sample(b.id, 0, "b1", T0 + 3);
    const log = assay.allLog();
    expect(log.map((entry) => entry.kind)).toEqual(["started", "started", "sample", "sample"]);
    expect(log.map((entry) => entry.experimentId)).toEqual([a.id, b.id, a.id, b.id]);
    expect(assay.diagnostics().running).toBe(0);
    expect(assay.diagnostics().decided).toBe(0);
  });
});

describe("templates and windows", () => {
  it("ports representative templates with verdict rules and starters", () => {
    expect(ASSAY_TEMPLATES.map((t) => t.domain)).toEqual(["briefings", "prompts"]);
    expect(templatesByDomain("briefings")).toEqual([ASSAY_TEMPLATES[0].hypothesis]);
    expect(templatesByDomain("prompts")).toEqual([ASSAY_TEMPLATES[1].hypothesis]);
    expect(Object.keys(TEMPLATE_VERDICTS).sort()).toEqual(["digest-length", "prompt-verbosity"]);

    expect(TEMPLATE_VERDICTS["digest-length"](0.7)).toBe("keep");
    expect(TEMPLATE_VERDICTS["digest-length"](0.5)).toBe("rollback");
    expect(TEMPLATE_VERDICTS["digest-length"](0.57)).toBe("extend");
    expect(TEMPLATE_VERDICTS["prompt-verbosity"](200)).toBe("rollback");
    expect(TEMPLATE_VERDICTS["prompt-verbosity"](221)).toBe("extend");

    const starter = TEMPLATE_STARTERS["digest-length"](T0);
    expect(starter.startedAt).toBe(T0);
    expect(starter.baseline).toBe(0.55);
    expect(starter.windowDays).toBe(14);
    expect(starter.metricKey).toBe("read-to-end rate");
  });

  it("ports representative windows with close and sample checks", () => {
    expect(ASSAY_WINDOWS.map((w) => w.id)).toEqual(["quick", "standard"]);
    expect(ASSAY_WINDOWS.map((w) => w.days)).toEqual([5, 14]);

    expect(WINDOW_CLOSED["quick"](T0, T0 + 4 * DAY)).toBe(false);
    expect(WINDOW_CLOSED["quick"](T0, T0 + 5 * DAY)).toBe(true);
    expect(WINDOW_CLOSED["standard"](T0, T0 + 13 * DAY)).toBe(false);
    expect(WINDOW_CLOSED["standard"](T0, T0 + 14 * DAY)).toBe(true);

    expect(WINDOW_ENOUGH["quick"](2)).toBe(false);
    expect(WINDOW_ENOUGH["quick"](3)).toBe(true);
    expect(WINDOW_ENOUGH["standard"](5)).toBe(false);
    expect(WINDOW_ENOUGH["standard"](6)).toBe(true);
  });
});
