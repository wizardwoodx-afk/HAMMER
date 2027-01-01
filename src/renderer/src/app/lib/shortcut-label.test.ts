import { describe, expect, it } from "vitest";
import { shortcutLabel } from "./shortcut-label";

describe("shortcutLabel", () => {
  it("keeps the symbols on a Mac", () => {
    expect(shortcutLabel("⌘⇧O", "darwin")).toBe("⌘⇧O");
  });
  it("writes the keys other computers have", () => {
    expect(shortcutLabel("⌘K", "linux")).toBe("Ctrl K");
    expect(shortcutLabel("⌘⇧O", "win32")).toBe("Ctrl Shift O");
  });
  it("leaves plain keys alone", () => {
    expect(shortcutLabel("G S", "win32")).toBe("G S");
  });
});
