import { afterEach, describe, expect, it } from "vitest";
import {
  engineForAgent,
  readAgentSettings,
  resetAgentSettingsCache,
  setAgentEngine,
} from "./agent-settings";

afterEach(() => {
  localStorage.clear();
  resetAgentSettingsCache();
});

describe("agent engine settings", () => {
  it("falls back when the operator never chose an engine", () => {
    expect(engineForAgent(readAgentSettings(), "agt_1", "work")).toBe("work");
  });

  it("remembers a choice per agent and persists it", () => {
    setAgentEngine("agt_1", "personal");
    expect(engineForAgent(readAgentSettings(), "agt_1", "work")).toBe("personal");
    expect(engineForAgent(readAgentSettings(), "agt_2", "work")).toBe("work");
    resetAgentSettingsCache();
    expect(engineForAgent(readAgentSettings(), "agt_1", "work")).toBe("personal");
  });

  it("clears a choice back to the fallback", () => {
    setAgentEngine("agt_1", "personal");
    setAgentEngine("agt_1", null);
    expect(engineForAgent(readAgentSettings(), "agt_1", "work")).toBe("work");
  });

  it("ignores corrupt stored values", () => {
    localStorage.setItem(
      "selfimpulse:agent-settings:v1",
      JSON.stringify({ engine: { agt_1: "bogus", agt_2: "work" } }),
    );
    resetAgentSettingsCache();
    expect(engineForAgent(readAgentSettings(), "agt_1", "personal")).toBe("personal");
    expect(engineForAgent(readAgentSettings(), "agt_2", "personal")).toBe("work");
  });
});
