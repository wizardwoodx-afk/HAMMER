/**
 * Router + cost ledger + failure chain suite — NO network and NO real SDK:
 * the z-ai-web-dev-sdk module is mocked (vi.mock), drivers are local
 * fakes, and the sim floor is either an explicit stub or a fake driver.
 *
 * Pins:
 *  - CostLedgerImpl sums (per space / per task), recency + the 500-row cap;
 *  - estimateCostUnits rules (sim free, ~1 unit / 400 chars, rounding);
 *  - RouterImpl routing (fast/strong/complexity boundary 0.66) + the
 *    health gate falling back to sim;
 *  - buildDefaultRouter wiring (zai when healthy, sim otherwise, openai
 *    when SELFIMPULSE_OS_MODEL=openai);
 *  - ModelFailureChain (primary success, sim fallback degraded, all-fail
 *    model_degraded, per-attempt timeout, ledger recording);
 *  - the sim loader's tolerance for the missing parallel sim module and
 *    the modelLayer() singleton.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { createMock } = vi.hoisted(() => ({ createMock: vi.fn() }));

vi.mock("z-ai-web-dev-sdk", () => ({
  default: { create: (...args: unknown[]) => createMock(...args) },
}));

import { CostLedgerImpl } from "./budget";
import { ModelFailureChain } from "./failure";
import { modelLayer, resetModelLayerForTests } from "./index";
import { RouterImpl, buildDefaultRouter, STRONG_COMPLEXITY_THRESHOLD } from "./router";
import {
  createSimFactory,
  loadSimDriver,
  resetSimLoaderForTests,
  stubSimDriver,
  SIM_STUB_TEXT,
} from "./sim-loader";
import { ZaiDriver } from "./zai-driver";
import type { CostLedgerRow } from "./types";
import type { ModelDriver, ModelRequest, ModelResponse } from "./types";

/* ------------------------------------------------------------------ */
/* Fixtures                                                             */
/* ------------------------------------------------------------------ */

function makeRequest(over: Partial<ModelRequest> = {}): ModelRequest {
  return {
    space: "desk",
    system: "sys",
    messages: [{ role: "user", content: "go" }],
    tools: [],
    turn: "fast",
    maxOutputChars: 500,
    ...over,
  };
}

/** A driver fake that counts calls and can fail on demand. */
interface FakeDriver extends ModelDriver {
  calls(): number;
}

function fakeDriver(
  id: string,
  over: { available?: boolean; text?: string; fail?: boolean } = {}
): FakeDriver {
  let count = 0;
  const respond = (): ModelResponse => ({
    text: over.fail ? null : (over.text ?? `${id} answer`),
    toolCalls: [],
    provider: id,
    model: `tag-${id}`,
    latencyMs: 5,
    costUnits: 1,
    degraded: false,
  });
  return {
    id,
    modelTag: `tag-${id}`,
    available: () => over.available ?? true,
    complete: async () => {
      count += 1;
      if (over.fail) throw new Error(`${id} exploded`);
      return respond();
    },
    stream: async (_request: ModelRequest, onDelta: (delta: string) => void) => {
      count += 1;
      if (over.fail) throw new Error(`${id} exploded`);
      const response = respond();
      if (response.text !== null) onDelta(response.text);
      return response;
    },
    calls: () => count,
  };
}

/** A minimal SDK client the ZaiDriver tests can cache on globalThis. */
function fakeZaiClient(): unknown {
  return {
    chat: {
      completions: {
        create: async () => ({ choices: [{ message: { content: '{"text":"ok"}' } }] }),
      },
    },
  };
}

beforeEach(() => {
  createMock.mockReset();
  const globals = globalThis as unknown as {
    __selfimpulseOsZai?: unknown;
    __selfimpulseOsModelLayer?: unknown;
  };
  delete globals.__selfimpulseOsZai;
  delete globals.__selfimpulseOsModelLayer;
  resetSimLoaderForTests();
});

/* ------------------------------------------------------------------ */
/* Cost ledger                                                          */
/* ------------------------------------------------------------------ */

describe("CostLedgerImpl", () => {
  it("records rows and sums per space and per task", () => {
    const ledger = new CostLedgerImpl();
    const rows: CostLedgerRow[] = [
      { at: "2025-01-01T00:00:01Z", space: "home", provider: "zai", model: "zai-chat", costUnits: 2, taskId: "tsk_1" },
      { at: "2025-01-01T00:00:02Z", space: "desk", provider: "openai", model: "gpt-4o-mini-style", costUnits: 3, taskId: "tsk_1" },
      { at: "2025-01-01T00:00:03Z", space: "home", provider: "sim", model: "sim", costUnits: 0, taskId: "tsk_2" },
    ];
    for (const row of rows) ledger.record(row);

    expect(ledger.totalFor("home")).toBe(2);
    expect(ledger.totalFor("desk")).toBe(3);
    expect(ledger.totalForTask("tsk_1")).toBe(5);
    expect(ledger.totalForTask("tsk_missing")).toBe(0);
    expect(ledger.recent(2)).toHaveLength(2);
    expect(ledger.recent(2)[0].costUnits).toBe(3); // newest kept, oldest-first
    expect(ledger.recent(2)[1].costUnits).toBe(0);
    expect(ledger.recent(0)).toEqual([]);
    expect(ledger.recent(-3)).toEqual([]);
  });

  it("caps at 500 rows, dropping the oldest", () => {
    const ledger = new CostLedgerImpl();
    for (let i = 0; i < 600; i += 1) {
      ledger.record({
        at: "2025-01-01T00:00:00Z",
        space: "desk",
        provider: "openai",
        model: "m",
        costUnits: i,
        taskId: null,
      });
    }
    expect(ledger.size()).toBe(500);
    expect(ledger.recent(1)[0].costUnits).toBe(599); // newest kept
    // Rows 100..599 survive: sum = (100 + 599) * 500 / 2 = 174_750.
    expect(ledger.totalFor("desk")).toBe(174_750);
  });

  it("estimates cost units: sim free, ~1 unit per 400 chars", () => {
    expect(CostLedgerImpl.estimateCostUnits("sim", 10_000)).toBe(0);
    expect(CostLedgerImpl.estimateCostUnits("SIM", 10_000)).toBe(0);
    expect(CostLedgerImpl.estimateCostUnits("zai", 0)).toBe(0);
    expect(CostLedgerImpl.estimateCostUnits("zai", 1)).toBe(1);
    expect(CostLedgerImpl.estimateCostUnits("zai", 399)).toBe(1);
    expect(CostLedgerImpl.estimateCostUnits("openai", 400)).toBe(1);
    expect(CostLedgerImpl.estimateCostUnits("openai", 401)).toBe(2);
    expect(CostLedgerImpl.estimateCostUnits("openai", 801)).toBe(3);
  });
});

/* ------------------------------------------------------------------ */
/* Router                                                               */
/* ------------------------------------------------------------------ */

describe("RouterImpl", () => {
  it("routes fast turns to the fast driver and strong turns to the strong driver", () => {
    const fast = fakeDriver("fast");
    const strong = fakeDriver("strong");
    const sim = fakeDriver("sim");
    const router = new RouterImpl(fast, strong, () => sim);
    expect(router.id).toBe("os-router");

    expect(router.driverFor("fast", { taskComplexity: 0.1 }).id).toBe("fast");
    expect(router.driverFor("strong", { taskComplexity: 0 }).id).toBe("strong");
  });

  it("routes by the 0.66 complexity boundary (inclusive) and clamps junk input", () => {
    const fast = fakeDriver("fast");
    const strong = fakeDriver("strong");
    const sim = fakeDriver("sim");
    const router = new RouterImpl(fast, strong, () => sim);

    expect(router.driverFor("fast", { taskComplexity: STRONG_COMPLEXITY_THRESHOLD }).id).toBe("strong");
    expect(router.driverFor("fast", { taskComplexity: 0.65 }).id).toBe("fast");
    expect(router.driverFor("fast", { taskComplexity: 0.99 }).id).toBe("strong");
    expect(router.driverFor("fast", { taskComplexity: Number.NaN }).id).toBe("fast");
  });

  it("falls back to sim when the picked driver is unavailable (health gate)", () => {
    const sim = fakeDriver("sim");
    const routerDeadFast = new RouterImpl(fakeDriver("fast", { available: false }), fakeDriver("strong"), () => sim);
    expect(routerDeadFast.driverFor("fast", { taskComplexity: 0.1 }).id).toBe("sim");

    const routerDeadStrong = new RouterImpl(fakeDriver("fast"), fakeDriver("strong", { available: false }), () => sim);
    expect(routerDeadStrong.driverFor("fast", { taskComplexity: 0.9 }).id).toBe("sim");
    expect(routerDeadStrong.driverFor("strong", { taskComplexity: 0.1 }).id).toBe("sim");
  });
});

describe("buildDefaultRouter", () => {
  it("picks the zai driver for both slots when the SDK client is healthy", async () => {
    createMock.mockResolvedValue(fakeZaiClient());
    expect(await new ZaiDriver().ensureReady()).toBe(true);

    const router = buildDefaultRouter({ simFactory: () => stubSimDriver() });
    expect(router.driverFor("fast", { taskComplexity: 0.1 }).id).toBe("zai");
    expect(router.driverFor("strong", { taskComplexity: 0.99 }).id).toBe("zai");
  });

  it("falls to the sim factory when the SDK cannot initialize", async () => {
    createMock.mockRejectedValue(new Error("SDK not configured"));
    const zai = new ZaiDriver();
    expect(await zai.ensureReady()).toBe(false);
    expect(zai.available()).toBe(false);

    const sim = fakeDriver("sim");
    const router = buildDefaultRouter({ simFactory: () => sim });
    expect(router.driverFor("fast", { taskComplexity: 0.1 }).id).toBe("sim");
    expect(router.driverFor("strong", { taskComplexity: 1 }).id).toBe("sim");
  });

  it("uses the openai driver when SELFIMPULSE_OS_MODEL=openai with URL and KEY", async () => {
    const prevModel = process.env.SELFIMPULSE_OS_MODEL;
    const prevUrl = process.env.SELFIMPULSE_OS_MODEL_URL;
    const prevKey = process.env.SELFIMPULSE_OS_MODEL_KEY;
    process.env.SELFIMPULSE_OS_MODEL = "openai";
    process.env.SELFIMPULSE_OS_MODEL_URL = "https://api.example.com/v1";
    process.env.SELFIMPULSE_OS_MODEL_KEY = "sk-test-1";
    try {
      // Fresh module registry so osConfig() re-reads the environment.
      vi.resetModules();
      const mod = await import("@/main/os/model/router");
      const router = mod.buildDefaultRouter({ simFactory: () => stubSimDriver() });
      expect(router.driverFor("fast", { taskComplexity: 0.2 }).id).toBe("openai");
      expect(router.driverFor("strong", { taskComplexity: 0.99 }).id).toBe("openai");
    } finally {
      if (prevModel === undefined) delete process.env.SELFIMPULSE_OS_MODEL;
      else process.env.SELFIMPULSE_OS_MODEL = prevModel;
      if (prevUrl === undefined) delete process.env.SELFIMPULSE_OS_MODEL_URL;
      else process.env.SELFIMPULSE_OS_MODEL_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SELFIMPULSE_OS_MODEL_KEY;
      else process.env.SELFIMPULSE_OS_MODEL_KEY = prevKey;
    }
  });
});

/* ------------------------------------------------------------------ */
/* Failure chain                                                        */
/* ------------------------------------------------------------------ */

describe("ModelFailureChain", () => {
  it("falls through to the sim stub and marks the response degraded", async () => {
    const failing = fakeDriver("primary-dead", { fail: true });
    const chain = new ModelFailureChain(failing, null, () => stubSimDriver());
    const result = await chain.complete(makeRequest());

    expect(result.provider).toBe("sim");
    expect(result.text).toBe(SIM_STUB_TEXT);
    expect(result.degraded).toBe(true);
    expect(result.costUnits).toBe(0);
    expect(failing.calls()).toBe(1);
  });

  it("returns the primary response undegraded without touching sim", async () => {
    const ok = fakeDriver("primary-ok", { text: "answer" });
    const sim = fakeDriver("sim-fake");
    const chain = new ModelFailureChain(ok, null, () => sim);
    const result = await chain.complete(makeRequest());

    expect(result.text).toBe("answer");
    expect(result.degraded).toBe(false);
    expect(ok.calls()).toBe(1);
    expect(sim.calls()).toBe(0);
  });

  it("throws OsError('model_degraded') after the whole chain fails", async () => {
    const chain = new ModelFailureChain(
      fakeDriver("a", { fail: true }),
      fakeDriver("b", { fail: true }),
      () => fakeDriver("sim-x", { fail: true })
    );
    await expect(chain.complete(makeRequest())).rejects.toMatchObject({
      code: "model_degraded",
      retryable: true,
    });
  });

  it("never stalls: a wedged primary is timed out and the sim floor answers", async () => {
    const hanging: ModelDriver = {
      id: "hang",
      modelTag: "hang",
      available: () => true,
      complete: () => new Promise<ModelResponse>(() => undefined),
      stream: () => new Promise<ModelResponse>(() => undefined),
    };
    const sim = fakeDriver("sim-t");
    const chain = new ModelFailureChain(hanging, null, () => sim, {
      policy: { maxAttempts: 3, fallbackOrder: [], timeoutMs: 25 },
    });
    const result = await chain.complete(makeRequest());
    expect(result.provider).toBe("sim-t");
    expect(result.degraded).toBe(true);
  });

  it("streams through to sim when the primary fails before emitting deltas", async () => {
    const failing = fakeDriver("stream-dead", { fail: true });
    const chain = new ModelFailureChain(failing, null, () => stubSimDriver());
    const deltas: string[] = [];
    const result = await chain.stream(makeRequest(), (delta) => deltas.push(delta));

    expect(deltas).toEqual([SIM_STUB_TEXT]);
    expect(result.text).toBe(SIM_STUB_TEXT);
    expect(result.degraded).toBe(true);
  });

  it("records successful attempts into the provided ledger", async () => {
    const ledger = new CostLedgerImpl();
    const ok = fakeDriver("primary-ok");
    const chain = new ModelFailureChain(ok, null, () => fakeDriver("sim-f"), { ledger });
    await chain.complete(makeRequest());

    expect(ledger.totalFor("desk")).toBe(1);
    expect(ledger.recent(1)[0]).toMatchObject({ provider: "primary-ok", space: "desk", taskId: null });
  });
});

/* ------------------------------------------------------------------ */
/* Sim loader + layer singleton                                        */
/* ------------------------------------------------------------------ */

describe("sim loader", () => {
  it("tolerates the missing sim module and hands out a working driver", async () => {
    const loaded = await loadSimDriver();
    expect(loaded === null || typeof loaded.complete === "function").toBe(true);

    const factory = createSimFactory();
    const driver = factory();
    expect(driver.available()).toBe(true); // stub or real sim — always usable
  });

  it("the stub echoes 'model layer initializing' (documented temporary state)", async () => {
    const stub = stubSimDriver();
    expect(stub.id).toBe("sim-stub");
    const result = await stub.complete(makeRequest());
    expect(result.text).toBe(SIM_STUB_TEXT);
    expect(result.costUnits).toBe(0);
    expect(result.degraded).toBe(true);
  });
});

describe("modelLayer()", () => {
  it("returns a memoised layer with the full shape (globalThis key)", () => {
    resetModelLayerForTests();
    const first = modelLayer();
    expect(modelLayer()).toBe(first); // memoised on globalThis
    expect(first.router.id).toBe("os-router");
    expect(first.drivers.zai.id).toBe("zai");
    expect(first.drivers.openai.id).toBe("openai");
    expect(first.failure.id).toBe("model-failure-chain");
    expect(first.ledger.totalFor("home")).toBe(0);
    resetModelLayerForTests();
  });
});
