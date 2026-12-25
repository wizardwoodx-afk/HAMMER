import { describe, expect, it } from "vitest";
import {
  DEFAULT_MODEL_PROFILES,
  THINKING_EFFORT_LEVELS,
  normalizeThinkingEffort,
} from "./modelCatalog";

/* Effort vocabulary law: six rungs everywhere (default | low | medium | high |
   xhigh | max), and every persisted spelling still parses onto the nearest
   rung so nothing stored before the change breaks. */
describe("thinking effort vocabulary", () => {
  it("offers Default / Low / Medium / High / XHigh / Max in display order", () => {
    expect(THINKING_EFFORT_LEVELS).toEqual([
      "default",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("keeps every rung readable", () => {
    for (const level of THINKING_EFFORT_LEVELS) {
      expect(normalizeThinkingEffort(level)).toBe(level);
    }
  });

  it("maps legacy persisted spellings to the nearest rung", () => {
    expect(normalizeThinkingEffort("minimal")).toBe("low");
    expect(normalizeThinkingEffort("mid")).toBe("medium");
    expect(normalizeThinkingEffort("extra")).toBe("xhigh");
    expect(normalizeThinkingEffort("extra-high")).toBe("xhigh");
    expect(normalizeThinkingEffort("x-high")).toBe("xhigh");
    expect(normalizeThinkingEffort("maximum")).toBe("max");
    expect(normalizeThinkingEffort("ultra")).toBe("max");
  });

  it("falls back to Default for absent or unknown values", () => {
    expect(normalizeThinkingEffort(undefined)).toBe("default");
    expect(normalizeThinkingEffort(null)).toBe("default");
    expect(normalizeThinkingEffort("")).toBe("default");
    expect(normalizeThinkingEffort("ultra-mega")).toBe("default");
  });

  it("every shipped profile still parses onto a rung", () => {
    for (const profile of DEFAULT_MODEL_PROFILES) {
      expect(THINKING_EFFORT_LEVELS).toContain(normalizeThinkingEffort(profile.thinkingEffort));
    }
  });
});
