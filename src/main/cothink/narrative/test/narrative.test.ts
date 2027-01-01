import { describe, expect, it } from "vitest";
import {
  AwayTier,
  BRIEFING_STYLES,
  BriefingComposer,
  PATTERN_BEATS,
  PATTERN_RESUMES,
  PATTERN_STALLS,
  STYLE_ORDERS,
  STYLE_TRIMS,
  THREAD_PATTERNS,
  awayTierFor,
  stylesForTier,
  type BriefingSection,
  type CampaignThread,
} from "@co-think/narrative";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const T0 = Date.parse("2026-11-19T09:00:00.000Z");

function thread(overrides: Partial<CampaignThread> = {}): CampaignThread {
  return { title: "Study", moved: "climbed one step", stalled: "", openLoop: "", ...overrides };
}

describe("absence grading", () => {
  it("classifies an absence into graded tiers", () => {
    expect(awayTierFor(2 * HOUR)).toBe(AwayTier.Hours);
    expect(awayTierFor(12 * HOUR)).toBe(AwayTier.Overnight);
    expect(awayTierFor(2 * DAY)).toBe(AwayTier.Weekend);
    expect(awayTierFor(4 * DAY)).toBe(AwayTier.WeekLong);
    expect(awayTierFor(8 * DAY)).toBe(AwayTier.Longer);
  });

  it("composes a quiet briefing when nothing moved", () => {
    const composer = new BriefingComposer();
    const briefing = composer.compose(T0, T0 + 2 * HOUR, []);
    expect(briefing.awayTier).toBe(AwayTier.Hours);
    expect(briefing.headline).toContain("quiet while you were away");
    expect(briefing.sections.map((s) => s.heading)).toEqual(["The one decision"]);
    expect(briefing.sections[0].lines).toEqual(["nothing needs you yet"]);
    expect(briefing.openLoopCount).toBe(0);
    expect(briefing.wordBudget).toBe(120);
  });

  it("groups advanced, stalled, and open loops into distinct sections", () => {
    const composer = new BriefingComposer();
    const briefing = composer.compose(T0, T0 + 2 * HOUR, [
      thread({ title: "A", moved: "climbed one step", openLoop: "waits on reply" }),
      thread({ title: "B", moved: "held steady", stalled: "stalled at plateau", openLoop: "waits on a decision" }),
      thread({ title: "C", moved: "flat", openLoop: "nothing" }),
    ]);
    expect(briefing.headline).toBe("2 of 3 climbed, 1 stalled, 2 loop(s) open");
    expect(briefing.openLoopCount).toBe(2);
    expect(briefing.sections.map((s) => s.heading)).toEqual([
      "What advanced",
      "What stalled, honestly",
      "Open loops that matter",
      "The one decision",
    ]);
    expect(briefing.sections[3].lines[0]).toContain("B wants a decision");
  });

  it("uses a tighter word budget for an overnight return than a weekend return", () => {
    const composer = new BriefingComposer();
    const threads = Array.from({ length: 6 }, (_, i) =>
      thread({ title: `T${i}`, moved: "climbed " + "word ".repeat(20) }),
    );
    const overnight = composer.compose(T0, T0 + 12 * HOUR, threads, "overnight-return");
    const weekend = composer.compose(T0, T0 + 2 * DAY, threads, "weekend-return");

    expect(overnight.awayTier).toBe(AwayTier.Overnight);
    expect(weekend.awayTier).toBe(AwayTier.Weekend);
    expect(overnight.wordBudget).toBe(100);
    expect(weekend.wordBudget).toBe(120);
    expect(overnight.styleKey).toBe("overnight-return");
    expect(weekend.styleKey).toBe("weekend-return");
    const overnightLines = overnight.sections.find((s) => s.heading === "What advanced")!.lines.length;
    const weekendLines = weekend.sections.find((s) => s.heading === "What advanced")!.lines.length;
    expect(overnightLines).toBeLessThan(weekendLines);
  });

  it("counts briefings by absence tier", () => {
    const composer = new BriefingComposer();
    composer.compose(T0, T0 + 12 * HOUR, []);
    composer.compose(T0, T0 + 12 * HOUR, []);
    composer.compose(T0, T0 + 2 * DAY, [thread()]);
    expect(composer.diagnostics()).toEqual({
      briefings: 3,
      byTier: { overnight: 2, weekend: 1 },
      threads: 4,
    });
    expect(composer.allBriefings()).toHaveLength(3);
  });
});

describe("thread continuity", () => {
  it("carries the same beat and resume line across successive briefings", () => {
    const composer = new BriefingComposer();
    const early = composer.continuityNarrative("steady-climb", 0.1)!;
    const later = composer.continuityNarrative("steady-climb", 0.3)!;
    expect(early.beat).toBe("baseline set");
    expect(later.beat).toBe("first deposits land");
    expect(later.resume).toBe(early.resume);
    expect(composer.continuityNarrative("steady-climb", 1).beat).toBe("hold at the ideal");
    expect(composer.continuityNarrative("tarpit-arc", 0.5).beat).toBe("calcification");
    expect(composer.continuityNarrative("missing", 0.5)).toBeNull();
  });

  it("keeps the thread as its own continuity section rather than a dump", () => {
    const composer = new BriefingComposer();
    const first = composer.compose(T0, T0 + 12 * HOUR, [thread({ title: "Study", beat: "baseline set" })], "overnight-return");
    const second = composer.compose(
      T0 + 2 * DAY,
      T0 + 2 * DAY + 12 * HOUR,
      [thread({ title: "Study", beat: "first deposits land", stalled: "stalled once" })],
      "weekend-return",
    );
    const firstThread = first.sections.find((s) => s.heading === "The thread")!;
    const secondThread = second.sections.find((s) => s.heading === "The thread")!;
    expect(firstThread.lines).toEqual(["Study: baseline set"]);
    expect(secondThread.lines).toEqual(["Study: first deposits land"]);
    expect(second.headline).toContain("stalled");
  });
});

describe("styles and patterns", () => {
  it("orders sections and trims lines under a style", () => {
    expect(BRIEFING_STYLES.map((s) => s.key)).toEqual(["overnight-return", "weekend-return"]);
    expect(stylesForTier("overnight")).toEqual(["Overnight Return"]);
    expect(stylesForTier("weekend")).toEqual(["Weekend Return"]);

    const input: BriefingSection[] = [
      { heading: "The one decision", lines: ["decide now"] },
      { heading: "Unknown", lines: ["drop this"] },
      { heading: "What advanced", lines: ["climbed"] },
    ];
    const ordered = STYLE_ORDERS["overnight-return"](input);
    expect(ordered.map((s) => s.heading)).toEqual(["What advanced", "The one decision"]);

    const lines = Array.from({ length: 10 }, (_, i) => `line ${i} ${"word ".repeat(20)}`);
    expect(STYLE_TRIMS["overnight-return"](lines).length).toBeLessThan(lines.length);
    expect(STYLE_TRIMS["weekend-return"](lines).length).toBeGreaterThanOrEqual(
      STYLE_TRIMS["overnight-return"](lines).length,
    );
  });

  it("exposes representative thread patterns with beats, stalls, and resumes", () => {
    expect(THREAD_PATTERNS.map((p) => p.key)).toEqual(["steady-climb", "tarpit-arc"]);
    expect(PATTERN_BEATS["steady-climb"](0)).toBe("baseline set");
    expect(PATTERN_BEATS["tarpit-arc"](0)).toBe("normal start");
    expect(PATTERN_STALLS["steady-climb"]()).toContain("plateau");
    expect(PATTERN_STALLS["tarpit-arc"]()).toContain("trap");
    expect(PATTERN_RESUMES["steady-climb"]()).toContain("cadence");
    expect(PATTERN_RESUMES["tarpit-arc"]()).toContain("escape");
  });
});
