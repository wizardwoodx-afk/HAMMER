/**
 * C003 regression: the WhatsApp SDK must not be part of the startup module graph.
 *
 * `whatsapp-web.js` statically imports `puppeteer`, which in turn pulls in
 * `@puppeteer/browsers`, `archiver`, `glob` and `minimatch`. Importing the
 * plugin (which the channel registry does at startup) must not load any of
 * that. The SDK is loaded only when a connection is actually attempted.
 *
 * The mock counts module loads so the boundary is proven at runtime, not just
 * asserted in source text.
 */
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ sdkLoads: 0 }));

vi.mock("whatsapp-web.js", () => {
  state.sdkLoads += 1;
  return {
    Client: class {
      on(): this {
        return this;
      }
      async initialize(): Promise<void> {
        throw new Error("initialize stopped by test");
      }
      async destroy(): Promise<void> {}
      info = null;
    },
    LocalAuth: class {
      constructor(_options: unknown) {}
    },
  };
});

import { WhatsAppChannelPlugin } from "./index";

describe("WhatsApp SDK load boundary (C003)", () => {
  it("loads the SDK only when connect() runs", async () => {
    // The module has already been imported by this test file. A static import
    // would have incremented the counter during import.
    expect(state.sdkLoads).toBe(0);

    const plugin = new WhatsAppChannelPlugin();
    await expect(plugin.connect()).rejects.toThrow("initialize stopped by test");

    expect(state.sdkLoads).toBe(1);
    // A failed connection must not leave the plugin wedged in "connecting".
    expect(plugin.connecting).toBe(false);
  });
});