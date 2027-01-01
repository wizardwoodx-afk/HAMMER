/**
 * SelfImpulse OS core — ported library entry point.
 *
 * This is the second implementation of the OS core (kernel, wall, encrypted
 * storage, schemas, policy, memory, model, agent loop, tools, connectors,
 * bridge). It is feature-flagged and not wired into the current agent yet.
 *
 * Enable it with SELFIMPULSE_OS_CORE=1 in the environment that loads this
 * module. The flag is read at call time so tests and tooling can toggle it.
 */

import {
  OS_CORE_ENV,
  OS_CORE_VERSION,
  assertOsCoreEnabled,
  osCoreEnabled,
  osCoreStatus
} from './feature';
import * as storage from './storage';
import * as policy from './policy';
import * as memory from './memory';
import * as model from './model';
import * as core from './core';
import * as connectors from './connectors';
import * as bridge from './bridge';

export {
  OS_CORE_ENV,
  OS_CORE_VERSION,
  assertOsCoreEnabled,
  osCoreEnabled,
  osCoreStatus
};
export type { OsCoreEnv } from './feature';

export { openStore, closeAllStores } from './storage';
export type { SpaceStore } from './storage';
export { PolicyEngine } from './policy/engine';
export { MemoryServiceImpl } from './memory/store';
export { AgentLoop } from './core/loop';
export { BridgeImpl, bridgePoolRoot } from './bridge/busyfree';

export type OsCore = {
  storage: typeof storage;
  policy: typeof policy;
  memory: typeof memory;
  model: typeof model;
  core: typeof core;
  connectors: typeof connectors;
  bridge: typeof bridge;
};

export { storage, policy, memory, model, core, connectors, bridge };

/**
 * Returns the ported core when the feature flag is on, otherwise null.
 * This is the single gate other app code should use before calling into it.
 */
export function getOsCore(): OsCore | null {
  if (!osCoreEnabled()) return null;
  return { storage, policy, memory, model, core, connectors, bridge };
}
