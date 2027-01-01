import { describe, expect, it } from "vitest";
/* Cron-description coverage only. The health-analysis and job-planning
 * blocks that used to live here were archived with their subjects
 * (watchdog/scheduler satellites) to
 * D:\SELFIMPULSE\archive\dead-code-2026-12-12\horizon-pollers. */
import {
  parseCron,
  describeCron,
  isAlways,
  describeNextRun,
  firesOnWeekend,
  weekdaysOnly,
} from "@co-think/horizon";

const NOW = Date.parse("2026-11-15T12:00:00.000Z");

describe("cron description", () => {
  it("describes common expressions in plain language", () => {
    expect(describeCron(parseCron("* * * * *"))).toBe("Every minute");
    expect(describeCron(parseCron("*/15 * * * *"))).toBe("Every 15 minutes");
    expect(describeCron(parseCron("0 9 * * *"))).toBe("Every day at 09:00");
    expect(describeCron(parseCron("0 9 * * mon"))).toBe("Every Monday at 09:00");
    expect(describeCron(parseCron("0 9 * * mon,wed"))).toBe("Every Monday and Wednesday at 09:00");
    expect(describeCron(parseCron("17 3 * * *"))).toBe("Every day at 03:17");
    expect(describeCron(parseCron("17 3 1 * *"))).toBe("Monthly on day 1 at 03:17");
    expect(describeCron(parseCron("30 4 * * *"))).toBe("Every day at 04:30");
  });

  it("describes step-hour expressions", () => {
    expect(describeCron(parseCron("0 */2 * * *"))).toBe("Every 2 hours at :00");
  });

  it("falls back to the raw expression when it cannot be phrased", () => {
    const parsed = parseCron("5-1 * * * *".replace("5-1", "1-5"));
    // A range minute field is not a simple step or single value -> raw fallback.
    expect(describeCron(parsed)).toBe(`Cron: ${parsed.raw}`);
  });

  it("detects always, weekend, and weekday-only expressions", () => {
    expect(isAlways(parseCron("* * * * *"))).toBe(true);
    expect(isAlways(parseCron("0 9 * * *"))).toBe(false);
    expect(firesOnWeekend(parseCron("0 9 * * *"))).toBe(true);
    expect(firesOnWeekend(parseCron("0 9 * * mon"))).toBe(false);
    expect(weekdaysOnly(parseCron("0 9 * * mon-fri"))).toBe(true);
    expect(weekdaysOnly(parseCron("0 9 * * mon"))).toBe(true);
    expect(weekdaysOnly(parseCron("0 9 * * sat"))).toBe(false);
  });

  it("describes the next run with a timestamp", () => {
    const text = describeNextRun(parseCron("*/15 * * * *"), new Date(NOW));
    expect(text).toContain("Every 15 minutes");
    expect(text).toContain("next ");
  });
});

