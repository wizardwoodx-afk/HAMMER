/**
 * SelfImpulse OS — bridge/index
 *
 * The bridge layer's public surface: BridgeImpl (busy/free + item
 * transfers, see busyfree.ts) plus `bridge()`, the process-wide accessor
 * memoised on globalThis (key `__selfimpulseOsBridge`) so Next dev hot
 * reloads share ONE bridge — and therefore ONE account-level policy pool —
 * per process. Contract re-exports from ./types are never redefined.
 */

/* Contract re-exports (never redefined — see CONTRACTS.md). */
export type {
  Bridge,
  BridgeDirection,
  BusyFreeWindow,
  BusyFreePolicy,
  BridgeBusyFreeRequest,
  BridgeBusyFreeAnswer,
  ItemTransferRequest,
  ItemTransferRecord,
} from "./types";
export { renderConflictAnswer } from "./types";

export { BridgeImpl, bridgePoolRoot, BRIDGE_USER_ID } from "./busyfree";
export type { BridgeOpts } from "./busyfree";

import { BridgeImpl } from "./busyfree";
import type { Bridge } from "./types";

const globalForBridge = globalThis as unknown as {
  __selfimpulseOsBridge?: Bridge;
};

/**
 * Process-wide bridge (memoised on globalThis, key `__selfimpulseOsBridge`).
 * Follows osConfig(): the account-level policy pool at `.data/os/bridge`
 * and the two space stores via openStore. Tests construct their own
 * BridgeImpl with injected stores instead and use resetBridgeForTests()
 * to clear this singleton between cases.
 */
export function bridge(): Bridge {
  if (globalForBridge.__selfimpulseOsBridge) {
    return globalForBridge.__selfimpulseOsBridge;
  }
  const instance: Bridge = new BridgeImpl();
  globalForBridge.__selfimpulseOsBridge = instance;
  return instance;
}

/** Test affordance: drop the memoised singleton (isolation between cases). */
export function resetBridgeForTests(): void {
  delete globalForBridge.__selfimpulseOsBridge;
}
