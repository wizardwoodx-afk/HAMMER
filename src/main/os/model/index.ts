/**
 * SelfImpulse OS — model/index
 *
 * The model layer's public surface: drivers (zai, openai-compatible), the
 * router, the failure chain and the cost ledger — plus modelLayer(), the
 * process-wide accessor memoised on globalThis (key __selfimpulseOsModelLayer)
 * so Next dev hot reloads share one layer instance.
 *
 * The sim driver (src/os/model/sim/**, a parallel task) is NEVER imported
 * statically from here; it is injected through the late-bound factory in
 * ./sim-loader, which tolerates the module being absent and hands out an
 * honest stub meanwhile. See ./sim-loader for the temporary-state contract.
 */

import { osConfig } from "@/main/os/kernel/config";
import { CostLedgerImpl } from "./budget";
import { OpenAiCompatibleDriver } from "./openai-driver";
import { ZaiDriver } from "./zai-driver";
import { buildDefaultRouter } from "./router";
import { ModelFailureChain } from "./failure";
import { createSimFactory, type SimDriverFactory } from "./sim-loader";
import type { CostLedger, ModelDriver, ModelRouter } from "./types";

/* Contract re-exports (never redefined — see CONTRACTS.md). */
export type {
  CostLedger,
  CostLedgerRow,
  ModelChatMessage,
  ModelDriver,
  ModelFailurePolicy,
  ModelRequest,
  ModelResponse,
  ModelRouter,
  ModelToolCall,
  ModelToolSpec,
  ModelTurn,
} from "./types";

export { CostLedgerImpl } from "./budget";
export type { FetchLike, OpenAiDriverOpts, OpenAiDriverHealth } from "./openai-driver";
export { OpenAiCompatibleDriver } from "./openai-driver";
export type { ZaiDriverOpts, ZaiDriverStats } from "./zai-driver";
export { ZaiDriver } from "./zai-driver";
export type { BuildDefaultRouterOpts } from "./router";
export { RouterImpl, buildDefaultRouter, STRONG_COMPLEXITY_THRESHOLD } from "./router";
export type { ModelFailureChainOpts } from "./failure";
export { ModelFailureChain, DEFAULT_FAILURE_POLICY } from "./failure";
export type { SimDriverFactory } from "./sim-loader";
export { createSimFactory, loadSimDriver, stubSimDriver, SIM_STUB_TEXT } from "./sim-loader";

/** The model layer as one object (router + chain + ledger + drivers). */
export interface ModelLayer {
  readonly router: ModelRouter;
  readonly ledger: CostLedger;
  readonly failure: ModelFailureChain;
  readonly drivers: {
    readonly zai: ModelDriver;
    readonly openai: ModelDriver;
  };
}

const globalForModelLayer = globalThis as unknown as {
  __selfimpulseOsModelLayer?: ModelLayer;
};

/**
 * Process-wide model layer (memoised on globalThis). The router follows
 * osConfig(); the failure chain's primary is the configured driver with
 * the other real driver as fallback and the sim floor after it. Callers
 * that want the router's per-turn pick inside the chain compose it with
 * failure.withPrimary(router.driverFor(...)).
 */
export function modelLayer(): ModelLayer {
  if (globalForModelLayer.__selfimpulseOsModelLayer) {
    return globalForModelLayer.__selfimpulseOsModelLayer;
  }
  const cfg = osConfig();
  const simFactory: SimDriverFactory = createSimFactory();
  const zai = new ZaiDriver();
  const openai = new OpenAiCompatibleDriver({
    baseUrl: cfg.modelBaseUrl,
    apiKey: cfg.modelApiKey,
  });

  const primary: ModelDriver = cfg.modelDriver === "openai" && openai.available() ? openai : zai;
  const fallback: ModelDriver | null = primary === openai ? zai : openai.available() ? openai : null;
  const failure = new ModelFailureChain(primary, fallback, simFactory);

  const layer: ModelLayer = {
    router: buildDefaultRouter({ simFactory }),
    ledger: new CostLedgerImpl(),
    failure,
    drivers: { zai, openai },
  };
  globalForModelLayer.__selfimpulseOsModelLayer = layer;
  return layer;
}

/** Test affordance: drop the memoised layer so the next call rebuilds it. */
export function resetModelLayerForTests(): void {
  delete globalForModelLayer.__selfimpulseOsModelLayer;
}
