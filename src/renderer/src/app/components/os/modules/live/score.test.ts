import { describe, expect, it } from "vitest";
import type { WorkRun } from "@/lib/work-record";
import { arc, daysBetween, entriesFromWork, marksFor, sealReason } from "../audit/entries";
import { headline, notesOf, spell } from "./score";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 4, day, hour, minute).getTime();
const run = (id: string, agentId: string, status: WorkRun["status"], steps: Array<[number, number | null, string?]>): WorkRun =>
  ({
    id, agentId, title: `Chat ${id}`, status, at: steps[0]![0], updated: Math.max(...steps.map(([start, end]) => end ?? start)), helpers: [], tokens: 0,
    steps: steps.map(([start, end, state], index) => ({ id: `s${index}`, at: start, end, kind: "read", title: `Step ${index}`, state: state ?? (end === null ? "running" : "ok") })),
  }) as unknown as WorkRun;

describe("the Live score", () => {
  const from = at(4, 10);
  const to = at(4, 11);

  it("lays steps on the clock, newest agent first, and clips what began earlier", () => {
    const parts = notesOf([run("a", "one", "done", [[at(4, 9, 30), at(4, 10, 15)]]), run("b", "two", "done", [[at(4, 10, 30), at(4, 10, 45)]])], from, to);
    expect(parts.map((part) => part.agentId)).toEqual(["two", "one"]);
    expect(parts[1]!.notes[0]).toMatchObject({ left: 0, width: 25, open: false });
    expect(parts[0]!.notes[0]).toMatchObject({ left: 50, width: 25 });
  });

  it("stretches a step to now only while its run is live", () => {
    const live = notesOf([run("a", "one", "running", [[at(4, 10, 30), null]])], from, to)[0]!.notes[0]!;
    expect(live).toMatchObject({ left: 50, width: 50, open: true });
    const cut = notesOf([run("a", "one", "paused", [[at(4, 10, 30), null]])], from, to)[0]!.notes[0]!;
    expect(cut).toMatchObject({ width: 0, open: false });
  });

  it("says who is working in one line", () => {
    expect(headline([])).toBe("It is quiet right now");
    expect(headline(["Pip", "Pip"])).toBe("Pip is working");
    expect(headline(["Pip", "Atlas", "Odette"])).toBe("Three agents are working");
  });

  it("spells a length of time", () => {
    expect([9_000, 252_000, 7_500_000].map(spell)).toEqual(["9 s", "4 m 12 s", "2 h 05 m"]);
  });
});

describe("the audit dial", () => {
  const now = at(4, 18);
  const entries = entriesFromWork([run("a", "one", "error", [[at(4, 6), at(4, 6, 30)], [at(3, 12), at(3, 12, 1), "error"], [at(1, 12), at(1, 12, 1)]])]);

  it("orders entries newest first and keeps failures", () => {
    expect(entries.map((entry) => entry.failed)).toEqual([false, true, false]);
    expect(entries[0]!.took).toBe(1_800_000);
  });

  it("puts today outside, and leaves out days beyond the last ring", () => {
    expect(marksFor(entries, now, 2).map((mark) => [mark.ring, mark.from])).toEqual([[0, 0.25], [1, 0.5]]);
  });

  it("counts calendar days, not lengths of 24 hours", () => {
    expect(daysBetween(at(3, 23, 59), at(4, 0, 1))).toBe(1);
  });

  it("starts the day at the top", () => {
    expect(arc(10, 0, 0.25)).toBe("M0.00 -10.00A10 10 0 0 1 10.00 0.00");
  });

  it("never calls a missing key store tampering", () => {
    expect(sealReason("safeStorage is unavailable")).toContain("still recorded");
    expect(sealReason("hash mismatch at 14")).toContain("does not match");
  });
});
