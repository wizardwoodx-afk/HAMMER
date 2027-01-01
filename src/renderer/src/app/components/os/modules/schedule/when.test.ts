import { describe, expect, it } from "vitest";
import { dayWords, nextRuns, whenWords } from "./when";

const plain = (text: string | null) => text?.replace(/\u202f/g, " ").toLowerCase();

describe("when an automation runs", () => {
  it("is said in words", () => {
    expect(plain(whenWords("30 8 * * 1-5"))).toMatch(/^every weekday at 0?8:30/);
    expect(plain(whenWords("0 9 * * 1"))).toMatch(/^every monday at/);
    expect(plain(whenWords("0 9 1 * *"))).toMatch(/^day 1 of every month at/);
    expect(whenWords("*/15 * * * *")).toBe("Every 15 minutes");
    expect(plain(whenWords("0 9 * * 0,6"))).toMatch(/^weekends at/);
    expect(whenWords("0 9 1 3 *")).toBeNull();
    expect(whenWords("not a cron")).toBeNull();
  });

  it("finds the next runs, never one already past", () => {
    /* Thursday 24 December 2026, 9:00 */
    const now = new Date(2026, 11, 24, 9, 0);
    const week = new Date(2026, 11, 31, 9, 0);
    const runs = nextRuns("0 9 * * 1-5", now, week);
    expect(runs.map((run) => run.getDate())).toEqual([25, 28, 29, 30, 31]);
    expect(nextRuns("0 0 31 2 *", now, new Date(2027, 11, 24))).toEqual([]);
  });

  it("names the day", () => {
    const now = new Date(2026, 11, 24, 23, 50);
    expect(dayWords(new Date(2026, 11, 25, 0, 5), now)).toMatch(/^Tomorrow at/);
    expect(dayWords(new Date(2026, 11, 28, 9, 0), now)).toMatch(/^Monday at/);
  });
});
