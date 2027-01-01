/**
 * SelfImpulse OS — model/sim-loader
 *
 * The bridge to the deterministic sim persona engine (src/os/model/sim/).
 * Since central integration this is a plain STATIC import, so the Next
 * bundler resolves it exactly like vitest does (the earlier dynamic-string
 * probe could not be bundled by turbopack/webpack and silently fell back
 * to the stub in the dev server).
 *
 * A defensive stub remains for cold/degraded paths: it answers with a
 * fixed line, 0 cost units, degraded flag set, and never throws — so the
 * OS boots and keeps serving under any module-graph oddity.
 */

import type { ModelDriver, ModelRequest, ModelResponse } from "./types";
import { simDriver } from "./sim/index";

/** A factory the router / failure chain call to obtain a sim driver. */
export type SimDriverFactory = () => ModelDriver;

/** What the stub answers when used as a defensive fallback. */
export const SIM_STUB_TEXT = "model layer initializing";

/** Module-level cache of the resolved sim driver. */
let cachedSim: ModelDriver | null = null;

/** Build the stub ModelResponse (free, degraded, never throws). */
function stubResponse(): ModelResponse {
  return {
    text: SIM_STUB_TEXT,
    toolCalls: [],
    provider: "sim",
    model: "sim-stub",
    latencyMs: 0,
    costUnits: 0,
    degraded: true,
  };
}

/**
 * The stand-in driver used on cold/degraded paths. It is deliberately
 * boring: available, echoes one fixed line, zero cost, degraded flag set
 * so downstream code can tell this apart from a real completion.
 */
export function stubSimDriver(): ModelDriver {
  return {
    id: "sim-stub",
    modelTag: "sim-stub",
    available: () => true,
    complete: async (_request: ModelRequest): Promise<ModelResponse> => stubResponse(),
    stream: async (_request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelResponse> => {
      const response = stubResponse();
      if (typeof onDelta === "function") onDelta(SIM_STUB_TEXT);
      return response;
    },
  };
}

/**
 * Load the real sim driver. Resolves the (cheap, memoised) singleton via
 * the static import; never throws.
 */
export async function loadSimDriver(): Promise<ModelDriver | null> {
  if (!cachedSim) cachedSim = simDriver();
  return cachedSim;
}

/**
 * Build a SimDriverFactory. Returns the real sim driver synchronously
 * (the singleton is cheap); the stub remains only as a defensive fallback.
 */
export function createSimFactory(): SimDriverFactory {
  void loadSimDriver();
  return () => cachedSim ?? stubSimDriver();
}

/** Test affordance: drop the memoised driver so the next load re-runs. */
export function resetSimLoaderForTests(): void {
  cachedSim = null;
}
