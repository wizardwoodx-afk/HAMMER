import { describe, expect, it } from "vitest";
import { parseCron, nextCronRun, prevCronRun, CronParseError } from "@co-think/horizon";

describe("cron parsing", () => {
  it("parses the 5-field dialect", () => {
    const parsed = parseCron("*/5 3 * * *");
    expect(parsed.minute.values).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    expect(parsed.hour.values).toEqual([3]);
    expect(parsed.dayOfMonth.wildcard).toBe(true);
  });

  it("supports ranges, lists, aliases, and steps", () => {
    expect(parseCron("1-5 * * * *").minute.values).toEqual([1, 2, 3, 4, 5]);
    expect(parseCron("1,15,30 * * * *").minute.values).toEqual([1, 15, 30]);
    expect(parseCron("* * * jan-mar *").month.values).toEqual([1, 2, 3]);
    expect(parseCron("* * * * mon-fri").dayOfWeek.values).toEqual([1, 2, 3, 4, 5]);
    expect(parseCron("0 */2 * * *").hour.values).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
  });

  it("normalizes sunday=7 to 0", () => {
    expect(parseCron("* * * * 7").dayOfWeek.values).toEqual([0]);
  });

  it("rejects malformed expressions", () => {
    expect(() => parseCron("* * * *")).toThrow(CronParseError);
    expect(() => parseCron("60 * * * *")).toThrow(CronParseError);
    expect(() => parseCron("a * * * *")).toThrow(CronParseError);
    expect(() => parseCron("5-1 * * * *")).toThrow(CronParseError);
  });
});

describe("cron next/prev", () => {
  it("computes the next matching minute", () => {
    const parsed = parseCron("*/15 * * * *");
    const after = new Date("2026-11-14T10:07:00Z");
    const next = nextCronRun(parsed, after);
    expect(next.getUTCMinutes()).toBe(15);
    expect(next.getUTCHours()).toBe(10);
  });

  it("rolls over hours and days", () => {
    const parsed = parseCron("30 4 * * *");
    const after = new Date("2026-11-14T10:00:00Z");
    const next = nextCronRun(parsed, after);
    expect(next.getUTCDate()).toBe(15);
    expect(next.getUTCHours()).toBe(4);
  });

  it("honors day-of-week restrictions", () => {
    const parsed = parseCron("0 9 * * mon");
    const after = new Date("2026-11-13T12:00:00Z"); // a Friday
    const next = nextCronRun(parsed, after);
    expect(next.getUTCDay()).toBe(1); // Monday
  });

  it("prev computes the slot just before", () => {
    const parsed = parseCron("0 * * * *");
    const before = new Date("2026-11-14T10:30:00Z");
    const prev = prevCronRun(parsed, before);
    expect(prev.getUTCHours()).toBe(10);
    expect(prev.getUTCMinutes()).toBe(0);
  });
});

describe("long-horizon memory", () => {
  it("distills conservative facts from user text", async () => {
    const { distillFactsFromRun, MemoryFactStore, renderFactsForContext, staleFacts } = await import("@co-think/horizon");
    const facts = distillFactsFromRun({
      runId: "run-distill",
      userMessages: ["I always want markdown drafts", "please always cite sources in summaries"],
      rejectionFeedback: ["use notes/drafts instead"],
      completionSummary: "done",
    });
    expect(facts.length).toBeGreaterThan(0);
    expect(facts.length).toBeLessThanOrEqual(5);
    expect(facts.every((fact) => fact.text.length > 0)).toBe(true);

    const store = new MemoryFactStore();
    for (const fact of facts) {
      store.put({
        id: `fact-${fact.text.length}`,
        text: fact.text,
        category: fact.category,
        sourceRunId: fact.sourceRunId,
        sourceEventId: null,
        createdAt: new Date().toISOString(),
        lastConfirmedAt: new Date().toISOString(),
        useCount: 0,
        supersededBy: null,
      });
    }
    const rendered = renderFactsForContext(store.active());
    expect(rendered).toContain("- [");
    expect(staleFacts(store, 90).length).toBe(0);
  });
});

/* Scheduler/watchdog test blocks archived with their subjects to
 * D:\SELFIMPULSE\archive\dead-code-2026-12-12\horizon-pollers (see the
 * horizon barrel comment). Cron + memory coverage above is unchanged. */
