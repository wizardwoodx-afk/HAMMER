/**
 * SelfImpulse OS — model/router
 *
 * The cheap-vs-strong routing decision. 'fast' turns and low-complexity
 * work go to the cheap driver; 'strong' turns and complexity >= 0.66 go to
 * the strong driver; ANY pick that fails its health gate (available() ==
 * false — unconfigured endpoint, cold client, open circuit breaker) falls
 * back to the sim driver, which never fails.
 *
 * buildDefaultRouter() wires the production defaults from osConfig():
 *   - SELFIMPULSE_OS_MODEL=openai (+ URL/KEY)  -> openai-compatible driver;
 *   - otherwise, when the sandbox SDK is healthy              -> zai driver
 *     (same instance for fast and strong — one provider, two intents);
 *   - otherwise, or SELFIMPULSE_OS_MODEL=sim   -> the sim driver via the
 *     late-bound sim factory.
 *
 * The router never talks to the network itself — the drivers' available()
 * is a local, synchronous check, so routing stays free of stalls.
 */

import { z } from "zod";
import { osConfig } from "@/main/os/kernel/config";
import type { ModelDriver, ModelRouter, ModelTurn } from "./types";
import { OpenAiCompatibleDriver } from "./openai-driver";
import { ZaiDriver } from "./zai-driver";
import { createSimFactory, type SimDriverFactory } from "./sim-loader";

/** Complexity at or above this routes to the strong driver. */
export const STRONG_COMPLEXITY_THRESHOLD = 0.66;

/** Options accepted by buildDefaultRouter. */
export interface BuildDefaultRouterOpts {
  /**
   * Injectable sim factory (tests pass deterministic fakes). Default: the
   * late-bound loader from ./sim-loader (stub until the sim module lands).
   */
  simFactory?: SimDriverFactory;
}

/** Clamp + validate the complexity signal (non-finite input reads as 0). */
function clampComplexity(value: number): number {
  const parsed = z.number().finite().safeParse(value);
  const raw = parsed.success ? parsed.data : 0;
  return Math.min(1, Math.max(0, raw));
}

/**
 * RouterImpl — the ModelRouter contract. Construct with (fast, strong,
 * simFactory); driverFor() applies turn + complexity + the health gate.
 */
export class RouterImpl implements ModelRouter {
  readonly id = "os-router";

  constructor(
    private readonly fast: ModelDriver,
    private readonly strong: ModelDriver,
    private readonly simFactory: SimDriverFactory
  ) {}

  /**
   * Pick the driver for one model turn: 'strong' turns or a complexity at
   * or above 0.66 route to the strong driver, everything else to the fast
   * driver; when the pick's available() is false the sim driver (the
   * never-fail floor) is returned instead.
   */
  driverFor(turn: ModelTurn, opts: { taskComplexity: number }): ModelDriver {
    const complexity = clampComplexity(opts.taskComplexity);
    const pick =
      turn === "strong" || complexity >= STRONG_COMPLEXITY_THRESHOLD ? this.strong : this.fast;
    if (pick.available()) return pick;
    return this.simFactory();
  }
}

/**
 * Build the production router from osConfig() + the late-bound sim
 * factory. Drivers are chosen per the SELFIMPULSE_OS_MODEL setting (see
 * the module header for the exact decision table); the zai driver is
 * shared between the fast and strong slots — the same provider serves
 * both intents today, and the router's job is the FUTURE swap point.
 */
export function buildDefaultRouter(opts: BuildDefaultRouterOpts = {}): RouterImpl {
  const cfg = osConfig();
  const simFactory: SimDriverFactory = opts.simFactory ?? createSimFactory();
  const openai = new OpenAiCompatibleDriver({
    baseUrl: cfg.modelBaseUrl,
    apiKey: cfg.modelApiKey,
  });
  const zai = new ZaiDriver();

  let fast: ModelDriver;
  let strong: ModelDriver;
  if (cfg.modelDriver === "openai" && openai.available()) {
    fast = openai;
    strong = openai;
  } else if (cfg.modelDriver !== "sim" && zai.available()) {
    fast = zai;
    strong = zai;
  } else {
    fast = simFactory();
    strong = simFactory();
  }
  return new RouterImpl(fast, strong, simFactory);
}
