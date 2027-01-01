/**
 * SelfImpulse OS — core/runtime
 *
 * The boot linchpin: ONE SpaceRuntime per space, wiring the store, keyring,
 * bus, policy registry + engine, memory service, tool executor, verifier
 * and agent loop into the object the rest of the OS touches. Runtimes are
 * memoised on globalThis (key __selfimpulseOsRuntimes) so Next dev hot
 * reloads share one set; bootOnce() is the idempotent double-boot guard
 * that stands both engines up exactly once per process.
 *
 * Wiring order is load-bearing: the ToolPolicyRegistry is seeded, the tools
 * barrels register their defs (mirroring policy rows), and ONLY THEN is the
 * PolicyEngine constructed — it snapshots the registry table, so a tool
 * registered after the engine would be denied by default.
 */

import { systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { osConfig } from "@/main/os/kernel/config";
import type { Space } from "@/main/os/kernel/space";
import { busFor } from "@/main/os/kernel/bus";
import { modelLayer } from "@/main/os/model";
import type { ModelFailureChain } from "@/main/os/model";
import type { CostLedger, ModelRouter } from "@/main/os/model/types";
import type { MemoryServiceImpl } from "@/main/os/memory";
import { memoryFor } from "@/main/os/memory";
import { PolicyEngine } from "@/main/os/policy/engine";
import { ToolPolicyRegistry } from "@/main/os/policy/registry";
import type { SpaceStore } from "@/main/os/storage/types";
import { openStore } from "@/main/os/storage";
import { HOME_TOOLS, registerHomeTools } from "@/main/os/tools/home";
import { DESK_TOOLS, registerDeskTools } from "@/main/os/tools/desk";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { seedDesk } from "@/main/os/seeds/desk";
import { seedHome } from "@/main/os/seeds/home";
import { AgentLoop } from "./loop";
import { ToolExecutor } from "./tools";
import { DeskVerifier } from "./verify";

/** One space's fully wired runtime — what routes and services receive. */
export interface SpaceRuntime {
  readonly space: Space;
  readonly store: SpaceStore;
  readonly memory: MemoryServiceImpl;
  readonly policy: PolicyEngine;
  readonly executor: ToolExecutor;
  readonly loop: AgentLoop;
  readonly bus: ReturnType<typeof busFor>;
  readonly keyring: SpaceKeyring;
  readonly clock: Clock;
  /** True when the demo seed ran (false when the marker was already there). */
  readonly seeded: boolean;
}

/** Options for buildRuntime — tests inject a memory-driver store + clock. */
export interface BuildRuntimeOpts {
  /** Pre-opened store (tests: testStore(space)); default: file driver. */
  store?: SpaceStore;
  /** Injectable clock (tests: fixedClock); default: systemClock. */
  clock?: Clock;
  /** Skip the lazy demo seed (default: seed when the marker is absent). */
  seed?: boolean;
}

/** The model surface modelLayer() hands the loop, as one typed object. */
function modelSurface(): { router: ModelRouter; ledger: CostLedger; failure: ModelFailureChain } {
  const layer = modelLayer();
  return { router: layer.router, ledger: layer.ledger, failure: layer.failure };
}

/**
 * buildRuntime — wire one space end-to-end. Order (binding):
 *   store → keyring → bus → seeded policy registry (+ barrel supplements) →
 *   memory service → ToolExecutor registering the space's ToolDefs →
 *   PolicyEngine (registry snapshot) bound to the executor → verifier
 *   (Desk) → AgentLoop on modelLayer() → lazy demo seed when unmarked.
 */
export async function buildRuntime(space: Space, opts: BuildRuntimeOpts = {}): Promise<SpaceRuntime> {
  const clock = opts.clock ?? systemClock;
  const store = opts.store ?? (await openStore(space));
  if (store.space !== space) {
    throw new Error(`store space '${store.space}' does not match requested runtime '${space}'`);
  }

  const keyring = keyringFor(space, osConfig().keySecret);
  const bus = busFor(space);

  // Policy registry: curated seed first, tool-barrel supplements after.
  const registry = new ToolPolicyRegistry(space);
  if (space === "home") {
    registerHomeTools(registry);
  } else {
    registerDeskTools(registry);
  }

  const memory = memoryFor(space, store, { bus, clock });

  // Tool executor: register defs BEFORE the engine snapshot is taken.
  const executor = new ToolExecutor({ space, store, registry, clock, bus });
  executor.register(space === "home" ? HOME_TOOLS : DESK_TOOLS);

  // Policy engine over the finished registry table, then bound late.
  const policy = new PolicyEngine({ table: registry.table(), store, clock });
  executor.bindPolicy(policy);

  const verifier = space === "desk" ? new DeskVerifier({ store }) : null;

  const loop = new AgentLoop({
    space,
    store,
    executor,
    policy,
    memory,
    model: modelSurface(),
    clock,
    bus,
    limits: osConfig().limits,
    keyring,
    verifier: verifier ?? undefined,
  });

  // Lazy demo seed: the seeds are marker-idempotent; failures are logged
  // content-blind (counts only) and never break the boot.
  let seeded = false;
  if (opts.seed !== false) {
    try {
      if (space === "home") {
        const counts = await seedHome(store, { clock });
        seeded = !counts.skipped;
      } else {
        const summary = await seedDesk(store, { clock });
        seeded = summary.seeded;
      }
    } catch (error) {
      const causeLength = error instanceof Error ? error.message.length : 0;
      console.warn(`[selfimpulse-os] ${space} seed skipped (cause ${causeLength} bytes, content-blind)`);
    }
  }

  return {
    space,
    store,
    memory,
    policy,
    executor,
    loop,
    bus,
    keyring,
    clock,
    seeded,
  };
}

/* ------------------------------------------------------------------ */
/* Process-wide memoisation                                            */
/* ------------------------------------------------------------------ */

/** The global runtime cache (hot-reload safe, one set per process). */
const globalForRuntimes = globalThis as unknown as {
  __selfimpulseOsRuntimes?: Partial<Record<Space, SpaceRuntime>>;
  __selfimpulseOsBooted?: boolean;
};

/** The memoised runtime cache (never exported raw). */
function runtimes(): Partial<Record<Space, SpaceRuntime>> {
  if (globalForRuntimes.__selfimpulseOsRuntimes === undefined) {
    globalForRuntimes.__selfimpulseOsRuntimes = {};
  }
  return globalForRuntimes.__selfimpulseOsRuntimes;
}

/** The Home runtime (memoised on globalThis; file driver + demo seed). */
export async function homeRuntime(): Promise<SpaceRuntime> {
  const cache = runtimes();
  if (cache.home === undefined) cache.home = await buildRuntime("home");
  return cache.home;
}

/** The Desk runtime (memoised on globalThis; file driver + demo seed). */
export async function deskRuntime(): Promise<SpaceRuntime> {
  const cache = runtimes();
  if (cache.desk === undefined) cache.desk = await buildRuntime("desk");
  return cache.desk;
}

/** Drop both memoised runtimes + the boot flag (test affordance). */
export function resetRuntimesForTests(): void {
  globalForRuntimes.__selfimpulseOsRuntimes = {};
  delete globalForRuntimes.__selfimpulseOsBooted;
}

/**
 * bootOnce — idempotent double-boot guard: stands both engines up exactly
 * once per process and returns them; later calls return the same pair.
 */
export async function bootOnce(): Promise<{ home: SpaceRuntime; desk: SpaceRuntime }> {
  if (globalForRuntimes.__selfimpulseOsBooted === true) {
    const cache = runtimes();
    if (cache.home !== undefined && cache.desk !== undefined) {
      return { home: cache.home, desk: cache.desk };
    }
  }
  const [home, desk] = await Promise.all([homeRuntime(), deskRuntime()]);
  globalForRuntimes.__selfimpulseOsBooted = true;
  return { home, desk };
}
