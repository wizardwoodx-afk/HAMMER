import { describe, expect, it } from "vitest";
import {
  CaptureChannel,
  CaptureEngine,
  FactKind,
  dayKey,
  extractFacts,
  screenImportance,
  transcriptImportance,
  validateAudioChunk,
  validateQuickCapture,
  validateScreenObservation,
  type AudioChunk,
  type QuickCapture,
  type Result,
  type ScreenObservation,
} from "@co-think/capture";

const NOW = new Date(2026, 10, 19, 12, 0, 0).getTime();
const TOMORROW = NOW + 86_400_000;
const DAY = dayKey(NOW);
const NEXT_DAY = dayKey(TOMORROW);

function must<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function screen(
  visibleText: string[],
  overrides: Partial<ScreenObservation> = {},
): ScreenObservation {
  return {
    at: NOW,
    appName: "Browser",
    windowTitle: "Course page",
    visibleText,
    source: "accessibility",
    ...overrides,
  };
}

function audio(transcript: string, at = NOW): AudioChunk {
  return { at, transcript, durationSeconds: 90, contextTitle: "Standup" };
}

function quick(text: string, at = NOW, origin = "chat"): QuickCapture {
  return { at, text, origin, modality: "text" };
}

describe("quick capture and day bundles", () => {
  it("creates a day bundle with a summary and derived facts", () => {
    const engine = new CaptureEngine();
    const summary = must(
      engine.ingestQuick(quick("We decided to ship. The launch is on November 24.")),
    );

    expect(summary.channel).toBe(CaptureChannel.Quick);
    expect(summary.title).toContain("Quick note via chat");
    expect(summary.importance).toBeCloseTo(0.6);

    expect(engine.days()).toEqual([DAY]);
    expect(engine.bundleFor(NOW)).toBe(engine.bundle(DAY));
    const bundle = engine.bundle(DAY)!;
    expect(bundle.channels).toEqual([CaptureChannel.Quick]);
    expect(bundle.summaries).toHaveLength(1);
    const kinds = bundle.derivedFacts.map((f) => f.kind);
    expect(kinds).toContain(FactKind.Decision);
    expect(kinds).toContain(FactKind.Date);
  });

  it("groups channels into one bundle and orders summaries by time", () => {
    const engine = new CaptureEngine();
    must(engine.ingestQuick(quick("first note", NOW)));
    must(
      engine.ingestScreen(
        screen(["second screen"], { windowTitle: "Notes", at: NOW + 1_000 }),
      ),
    );
    must(engine.ingestAudio(audio("third item", NOW + 2_000)));

    const bundle = engine.bundle(DAY)!;
    expect(bundle.channels).toEqual([
      CaptureChannel.Quick,
      CaptureChannel.Eyes,
      CaptureChannel.Ears,
    ]);
    expect(bundle.summaries.map((s) => s.at)).toEqual([
      NOW,
      NOW + 1_000,
      NOW + 2_000,
    ]);
    expect(engine.days()).toEqual([DAY]);
    expect(engine.bundleStats(DAY)).toMatchObject({
      summaries: 3,
      rawSegments: 3,
    });
  });
});

describe("eyes and ears channels", () => {
  it("scores screen salience and skips excluded windows", () => {
    const engine = new CaptureEngine();
    const observed = screen([
      "Exam due Friday",
      "Submit the assignment",
      "Meeting at 3",
    ]);
    const summary = must(engine.ingestScreen(observed));

    expect(summary?.channel).toBe(CaptureChannel.Eyes);
    expect(summary?.detail).toContain("Exam due Friday");
    expect(summary?.importance).toBeGreaterThan(0.5);
    expect(screenImportance(observed)).toBe(summary?.importance);

    const blocked = must(
      engine.ingestScreen(
        screen(["secret"], {
          appName: "Vault",
          windowTitle: "Password manager",
        }),
      ),
    );
    expect(blocked).toBeNull();
    expect(engine.diagnostics().screen).toBe(1);

    const disabled = new CaptureEngine({ eyesEnabled: false });
    expect(must(disabled.ingestScreen(observed))).toBeNull();
    expect(disabled.channelState()).toEqual({ eyes: false, ears: true, quick: true });
  });

  it("reduces transcribed speech into decisions and commitments", () => {
    const engine = new CaptureEngine();
    const chunk = audio("We decided to go with option A. I'll send the file.");
    const summary = must(engine.ingestAudio(chunk));

    expect(summary?.channel).toBe(CaptureChannel.Ears);
    expect(summary?.title).toContain("Standup");
    expect(summary?.detail).toContain("We decided");
    expect(transcriptImportance(chunk)).toBeGreaterThan(0.5);
    expect(engine.diagnostics().audio).toBe(1);

    const kinds = engine.bundle(DAY)!.derivedFacts.map((f) => f.kind);
    expect(kinds).toContain(FactKind.Decision);
    expect(kinds).toContain(FactKind.Commitment);

    const muted = new CaptureEngine({ earsEnabled: false });
    expect(must(muted.ingestAudio(chunk))).toBeNull();
  });
});

describe("fact extraction", () => {
  it("finds dates, deadlines and decisions without duplicates", () => {
    const facts = extractFacts(
      "The exam is on November 24. The deadline is Friday. We decided to study. We decided to study.",
      CaptureChannel.Quick,
      NOW,
    );
    const kinds = facts.map((f) => f.kind);
    expect(kinds).toContain(FactKind.Date);
    expect(kinds).toContain(FactKind.Deadline);
    expect(kinds).toContain(FactKind.Decision);
    expect(kinds.filter((k) => k === FactKind.Decision)).toHaveLength(1);
    expect(facts.every((f) => f.confidence > 0 && f.confidence <= 1)).toBe(true);
    expect(facts.every((f) => f.sourceChannel === CaptureChannel.Quick)).toBe(true);
  });

  it("finds exam-like dates in a day bundle", () => {
    const engine = new CaptureEngine();
    must(engine.ingestQuick(quick("The final is on December 2.")));
    const found = engine.findExamLike(DAY);
    expect(found).toHaveLength(1);
    expect(found[0].kind).toBe(FactKind.Date);
    expect(found[0].statement).toContain("December 2");
    expect(engine.findExamLike("1999-01-01")).toEqual([]);
  });

  it("searches facts newest first and caps the result set", () => {
    const engine = new CaptureEngine();
    for (let i = 0; i < 60; i++) {
      must(engine.ingestQuick(quick(`We decided item ${i}`, NOW + i * 1_000)));
    }
    const hits = engine.searchFacts("decided");
    expect(hits).toHaveLength(50);
    expect(hits[0].fact.statement).toContain("item 59");
    expect(hits[0].day).toBe(DAY);
    expect(engine.searchFacts("   ")).toEqual([]);
  });

  it("honors a configured per-day fact cap", () => {
    const engine = new CaptureEngine({ maxFactsPerDay: 1 });
    must(engine.ingestQuick(quick("We decided one. We decided two.")));
    expect(engine.bundle(DAY)?.derivedFacts).toHaveLength(1);
    expect(engine.diagnostics().facts).toBe(1);
    expect(new CaptureEngine({ maxFactsPerDay: 0 }).diagnostics().facts).toBe(0);
  });
});

describe("verified day delete", () => {
  it("removes a whole day and leaves other days untouched", () => {
    const engine = new CaptureEngine();
    must(engine.ingestQuick(quick("We decided to ship on November 24.", NOW)));
    must(
      engine.ingestScreen(
        screen(["Exam due Friday"], { windowTitle: "Course", at: NOW + 1_000 }),
      ),
    );
    must(engine.ingestQuick(quick("We decided to rest.", TOMORROW)));

    const before = engine.bundleStats(DAY)!;
    expect(before.summaries).toBe(2);
    expect(before.rawSegments).toBe(2);

    const deleted = engine.deleteDay(DAY);
    expect(deleted).toEqual({
      existed: true,
      summariesRemoved: before.summaries,
      factsRemoved: before.facts,
      rawSegmentsRemoved: before.rawSegments,
    });
    expect(engine.bundle(DAY)).toBeUndefined();
    expect(engine.bundleStats(DAY)).toBeNull();
    expect(engine.days()).toEqual([NEXT_DAY]);
    expect(engine.bundle(NEXT_DAY)?.summaries).toHaveLength(1);
    expect(engine.searchFacts("November").some((h) => h.day === DAY)).toBe(false);
    expect(engine.searchFacts("decided").some((h) => h.day === NEXT_DAY)).toBe(true);
    expect(engine.findExamLike(DAY)).toEqual([]);
    expect(engine.diagnostics().purgedDays).toBe(1);

    const missing = engine.deleteDay("2020-01-01");
    expect(missing.existed).toBe(false);
    expect(missing.summariesRemoved).toBe(0);
  });
});

describe("retention and validation", () => {
  it("drops old raw segments while keeping derived facts", () => {
    const engine = new CaptureEngine({ rawRetentionDays: 1 });
    must(engine.ingestQuick(quick("We decided to keep this.")));
    const dropped = engine.enforceRetention(NOW + 2 * 86_400_000);
    expect(dropped).toBe(1);
    expect(engine.bundleStats(DAY)?.rawSegments).toBe(0);
    expect(engine.bundle(DAY)?.derivedFacts).toHaveLength(1);
    expect(engine.searchFacts("decided")).toHaveLength(1);
  });

  it("reports invalid input with the workspace error code", () => {
    const badScreen: ScreenObservation = {
      at: Number.NaN,
      appName: "",
      windowTitle: "",
      visibleText: [],
      source: "",
    };
    const checked = validateScreenObservation(badScreen);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.error.code).toBe("common/invalid-input");

    expect(validateAudioChunk({ ...audio("hi"), durationSeconds: -1 }).ok).toBe(false);
    expect(
      validateQuickCapture({
        ...quick("hi"),
        modality: "video" as QuickCapture["modality"],
      }).ok,
    ).toBe(false);

    const engine = new CaptureEngine();
    expect(engine.ingestScreen(badScreen).ok).toBe(false);
    expect(engine.ingestQuick({ ...quick(""), origin: "" }).ok).toBe(false);
    expect(engine.diagnostics()).toMatchObject({
      screen: 0,
      audio: 0,
      quick: 0,
      facts: 0,
    });
    expect(validateQuickCapture(quick("ok")).ok).toBe(true);
  });
});
