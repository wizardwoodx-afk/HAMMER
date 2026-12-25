// runtime/composition.ts — createCoWork: THE composition root.
/**
 * Wires every feature module into the working engine (Spec §7.2/§7.5):
 *
 * ```text
 *                    ┌── gateway (global: transports, routing, budget ledger)
 *   llmTransports ───┤
 *                    └── RunAwareGatewayDispatcher ── llm.reason (tools)
 *   governance (global policy engine + redaction + audit; per-run gates)
 *   tools (builtins + MCP, command policy pre-check)
 *   memory · skills(per-root) · scratchpad(per-root)
 *   economics (governor; actions → live runs) · observability
 *   replay engine (audit-verified) · broker (human round trips)
 *   CoWorkRun per active run (planner/executor/context/verifier run-scoped)
 * ```
 *
 * Global instances carry NO per-run event sinks — every event lands in the
 * run that caused it, appended by run-scoped adapters (see runLoop.ts and
 * INTEGRATION.md for the full rationale and the list of module extensions).
 */

import { EngineError, toEngineError, ValidationError } from "../shared/errors";
import { opaqueId } from "../shared/ids";
import type {
  Budget,
  IGateway,
  ModelCallFailure,
  ModelCallRequest,
  ModelCallResponse,
  RoutingRule,
} from "../shared/gateway";
import { createGateway, DEFAULT_BIG_TASKS, DEFAULT_SMALL_TASKS } from "../gateway";
import type { Gateway } from "../gateway";
import {
  createGovernance,
  evaluatePolicy,
  parsePolicy,
  policyInputFor,
  seedDefaultPolicies,
  type Governance,
  type PolicyDoc,
} from "../governance";
import { createBuiltins, loadMcpConfig } from "../tools";
import { createMemorySystem } from "../memory";
import type { MemorySystem } from "../memory";
import { createSkills } from "../skills";
import type { Skills } from "../skills";
import { createVerifier } from "../verifier";
import type { Verifier } from "../verifier";
import { createEconomics } from "../economics";
import type { Economics } from "../economics";
import { createObservability } from "../observability";
import type { Observability } from "../observability";
import { EnterpriseControlPlane } from "../enterprise";
import type { Host } from "../host/types";
import type { PolicyRecordData, StoragePorts } from "../storage/ports";
import { runRecordToSummary } from "../storage/ports";
import type { RunStatus } from "../shared/run";
import type { CoWorkApi, CoWorkDeps } from "./types";
import type {
  EngineConfig,
  GovernorSnapshot,
  HealthReport,
  MemoryListItem,
  MemoryRecordInputDto,
  PermissionRequest,
  PolicyUpsertInput,
  RunConfigInput,
  RunEventsPage,
  RunListItem,
  SkillProposalInput,
} from "./types";
import { PermissionBroker } from "./permissions";
import { WorkspaceScratchpad } from "./scratchpad";
import {
  CoWorkRun,
  type PolicySnapshotEntry,
  type RuntimeDeps,
} from "./runLoop";
import { resumeRun } from "./resume";
import { ReplayEngine } from "./replay";
import type { ReplayResult } from "./replay";
import { createDetachedHandle, createRunHandle, type RunHandle } from "./runHandle";

// Re-export the public composition contracts through the module surface.
export type { CoWorkApi, CoWorkDeps } from "./types";

// ---------------------------------------------------------------------------
// Validation + small builders
// ---------------------------------------------------------------------------

/** Validate the composition input; throw typed errors on bad wiring. */
function validateCoWorkDeps(deps: CoWorkDeps): void {
  if (!deps || typeof deps !== "object") {
    throw new ValidationError("runtime.bad_deps", "createCoWork requires a deps object");
  }
  if (!deps.host || !deps.host.fs || !deps.host.crypto || !deps.host.time) {
    throw new ValidationError("runtime.bad_deps", "deps.host must provide fs, crypto and time");
  }
  if (!deps.storage || !deps.storage.runs || !deps.storage.events) {
    throw new ValidationError("runtime.bad_deps", "deps.storage must provide the storage ports");
  }
  if (!Array.isArray(deps.llmTransports)) {
    throw new ValidationError("runtime.bad_deps", "deps.llmTransports must be an array");
  }
  const config = deps.config;
  if (!config || typeof config.defaultWorkspaceRoot !== "string" || config.defaultWorkspaceRoot.length === 0) {
    throw new ValidationError("runtime.bad_deps", "deps.config.defaultWorkspaceRoot is required");
  }
  if (!config.principal || typeof config.principal.id !== "string") {
    throw new ValidationError("runtime.bad_deps", "deps.config.principal is required");
  }
  if (!config.modelNames || typeof config.modelNames.big !== "string" || typeof config.modelNames.small !== "string") {
    throw new ValidationError("runtime.bad_deps", "deps.config.modelNames {big, small} is required");
  }
}

/**
 * Build the default routing table from the engine's model names (big →
 * plan/critique/synthesize; small → reason/summarize/extract/grade/reflect;
 * class wildcards + the synthetic embed row for the settings UI).
 */
function routingFromModelNames(names: { big: string; small: string }): RoutingRule[] {
  const rules: RoutingRule[] = [];
  for (const task of DEFAULT_BIG_TASKS) {
    rules.push({
      modelClass: "big",
      task,
      provider: "zai",
      model: names.big,
      fallbacks: ["anthropic", "openai", "deepseek"],
      priority: 100,
    });
  }
  for (const task of DEFAULT_SMALL_TASKS) {
    rules.push({
      modelClass: "small",
      task,
      provider: "zai",
      model: names.small,
      fallbacks: ["deepseek", "openai", "google"],
      priority: 80,
    });
  }
  rules.push({
    modelClass: "big",
    task: "*",
    provider: "zai",
    model: names.big,
    fallbacks: ["anthropic", "openai"],
    priority: 10,
  });
  rules.push({
    modelClass: "small",
    task: "*",
    provider: "zai",
    model: names.small,
    fallbacks: ["deepseek", "google"],
    priority: 10,
  });
  rules.push({
    modelClass: "embed",
    task: "*",
    provider: "local",
    model: "local-embed",
    fallbacks: [],
    priority: 1,
  });
  return rules;
}

// ---------------------------------------------------------------------------
// The run-aware gateway dispatcher
// ---------------------------------------------------------------------------

/**
 * Routes model calls to the LIVE run that issued them: requests carrying a
 * `runId` (added to the shared contract — `llm.reason` passes `ctx.runId`)
 * go through that run's {@link RunScopedGateway} (budget attribution +
 * `model.*` events + economics tick); everything else hits the global
 * gateway under the synthetic `global` scope.
 */
class RunAwareGatewayDispatcher implements IGateway {
  constructor(
    private readonly global: Gateway,
    private readonly runGateways: Map<string, IGateway>,
  ) {}

  async call<Out>(
    req: ModelCallRequest<Out>,
  ): Promise<{ ok: true; response: ModelCallResponse<Out> } | { ok: false; failure: ModelCallFailure }> {
    const scoped = req.runId !== undefined ? this.runGateways.get(req.runId) : undefined;
    return scoped ? scoped.call(req) : this.global.call(req);
  }

  budget(runId: string) {
    return this.global.budget(runId);
  }
  setBudget(runId: string, budget: Budget) {
    this.global.setBudget(runId, budget);
  }
  routing() {
    return this.global.routing();
  }
  setRouting(rules: RoutingRule[]) {
    this.global.setRouting(rules);
  }
  providers() {
    return this.global.providers();
  }
  cacheHitRate(runId: string) {
    return this.global.cacheHitRate(runId);
  }
  recordUsage(entry: Parameters<Gateway["recordUsage"]>[0]) {
    this.global.recordUsage(entry);
  }
}

// ---------------------------------------------------------------------------
// The composition root
// ---------------------------------------------------------------------------

/**
 * Compose the full engine from the deployment's dependencies.
 *
 * @param deps - host, storage, transports, web capabilities, engine config.
 * @returns the {@link CoWorkApi} — the service shell's entire engine surface.
 * @throws {ValidationError} on malformed wiring (fail fast, fail loud).
 * @example
 * ```ts
 * const engine = createCoWork({ host, storage, llmTransports: [zai], config });
 * const run = await engine.createRun({ goal: "Ship the landing page" });
 * ```
 */
export function createCoWork(deps: CoWorkDeps): CoWorkApi {
  validateCoWorkDeps(deps);
  const host: Host = deps.host;
  const storage: StoragePorts = deps.storage;
  const config: EngineConfig = deps.config;

  // -- registries (mutated by run lifecycles) -------------------------------
  const activeRuns = new Map<string, CoWorkRun>();
  const runGateways = new Map<string, IGateway>();
  const scratchpads = new Map<string, WorkspaceScratchpad>();
  const skillsByRoot = new Map<string, Skills>();
  const mcpConnectedRoots = new Set<string>();
  let policySnapshot: PolicySnapshotEntry[] = [];
  let closed = false;

  // -- gateway (global, single instance) --------------------------------------
  const transports = new Map<string, import("../host/llm").LlmTransport>(
    deps.llmTransports.map((t) => [t.id, t] as [string, import("../host/llm").LlmTransport]),
  );
  const gateway = createGateway({
    transports,
    clock: () => host.time.nowIso(),
    defaultRouting: routingFromModelNames(config.modelNames),
    zaiModel: config.modelNames.big,
  });

  // -- broker + governance (global) --------------------------------------------
  const broker = new PermissionBroker({
    approvals: storage.approvals,
    crypto: host.crypto,
    time: host.time,
  });
  const governance: Governance = createGovernance({
    policyStore: storage.policies,
    approvalStore: storage.approvals,
    redactionVault: storage.redactionVault,
    crypto: host.crypto,
    clock: host.time,
    // WHY noop events: the global stack is process-level; per-run gates (in
    // CoWorkRun) carry the run-scoped event sinks. The global gate exists
    // only as the API/health surface.
    events: undefined,
    userPrompt: broker,
    principalResolver: () => config.principal,
  });

  const enterprise = new EnterpriseControlPlane({
    host,
    storage,
    config,
    policyEngine: governance.policyEngine,
  });

  // -- the run-aware dispatcher + tools ----------------------------------------
  const dispatcher = new RunAwareGatewayDispatcher(gateway, runGateways);
  const net = governance.egress.guardFetch(host.net);
  const tools = createBuiltins({
    fs: host.fs,
    process: host.process,
    net,
    ...(deps.webSearch !== undefined ? { search: deps.webSearch } : {}),
    ...(deps.pageReader !== undefined ? { pageReader: deps.pageReader } : {}),
    gateway: dispatcher,
    clock: () => host.time.nowIso(),
    monotonic: () => host.time.monotonicMs(),
    // Shell pre-spawn policy check: the gate (correct run root) remains the
    // enforcement point; this extra check uses the default root — binary
    // allowlist rules evaluate identically, root-relative rules approximate
    // (single-workspace deployments are exact).
    commandPolicy: {
      check: (command, cwd) => {
        void cwd;
        // Synchronous verdict over the cached snapshot (see policySnapshot).
        const input = policyInputFor({
          tool: "shell.run",
          risk: "medium",
          args: { command },
          workspaceRoot: config.defaultWorkspaceRoot,
          principal: config.principal,
        });
        for (const { record, doc } of policySnapshot) {
          if (
            record.scope === "workspace" &&
            record.workspaceRoot &&
            record.workspaceRoot !== config.defaultWorkspaceRoot
          ) {
            continue;
          }
          const verdict = evaluatePolicy(doc, input);
          if (verdict.decision === "deny") {
            return { ok: false, reason: `policy denied: ${verdict.ruleId ?? "(unknown rule)"}` };
          }
        }
        return { ok: true };
      },
    },
  });

  // -- memory + skills + scratchpad (per-root caches) ---------------------------
  for (const tool of deps.extraTools ?? []) {
    tools.registry.register(tool);
  }
  const memory: MemorySystem = createMemorySystem({
    store: storage.memory,
    clock: () => host.time.nowIso(),
  });

  /** Scratchpad for a workspace root (created on first use, then cached). */
  const scratchpadFor = (root: string): WorkspaceScratchpad => {
    let pad = scratchpads.get(root);
    if (!pad) {
      pad = new WorkspaceScratchpad(root, host.fs, () => host.time.nowIso());
      scratchpads.set(root, pad);
    }
    return pad;
  };

  /** Skills subsystem for a workspace root (loaded lazily on first use). */
  const skillsFor = (root: string): Skills => {
    let existing = skillsByRoot.get(root);
    if (existing) return existing;
    existing = createSkills({
      fs: host.fs,
      store: storage.skills,
      gateway: dispatcher,
      clock: host.time,
      dirs: {
        workspaceRoot: root,
        ...(config.orgSkillsDir !== undefined ? { orgSkillsDir: config.orgSkillsDir } : {}),
      },
    });
    skillsByRoot.set(root, existing);
    // Fire-and-forget initial load; the retriever falls back to store records.
    void existing.loadConfigured().catch(() => undefined);
    return existing;
  };

  // -- economics (governor; actions close over the run registry) -----------------
  const economics: Economics = createEconomics({
    budget: storage.budget,
    gateway,
    clock: host.time,
    // Events are appended per-run from governor tick results (runLoop).
    events: undefined,
    actions: {
      pauseRun(runId: string, reason: string): void {
        activeRuns.get(runId)?.pauseFromGovernor(reason);
      },
      notifyUser(runId: string, message: string): void {
        const run = activeRuns.get(runId);
        if (run) void run.notify(message);
      },
    },
  });

  // -- observability (global; attached per-run by the run loop) ------------------
  const observability: Observability = createObservability({ clock: host.time });

  // -- verifier (global surface: meta mining + health; runs use per-run copies) --
  const verifier: Verifier = createVerifier({
    gateway,
    fs: host.fs,
    memory: storage.memory,
    runs: storage.runs,
    clock: host.time,
    eventReader: {
      readRange: (runId, from, to) => storage.events.readRange(runId, from, to),
    },
  });

  // -- policy snapshot (sync cache for the planner pre-check + shell policy) ------
  async function refreshPolicySnapshot(): Promise<void> {
    const records = await storage.policies.list({ enabledOnly: true });
    const entries: PolicySnapshotEntry[] = [];
    for (const record of records) {
      try {
        const doc: PolicyDoc = parsePolicy(record.source);
        if (doc.name === record.name) entries.push({ record, doc });
      } catch {
        // Parity with the policy engine: a broken policy is skipped (and is
        // visible through health()'s policy check).
      }
    }
    policySnapshot = entries;
  }

  // Seed the default policy pack for the default workspace (idempotent by
  // name — never clobbers administrator intent) and warm the snapshot.
  const startup = seedDefaultPolicies(governance.policyEngine, config.defaultWorkspaceRoot)
    .then(() => refreshPolicySnapshot())
    .catch(() => undefined);

  // -- MCP (lazy per-workspace connect) ------------------------------------------
  async function ensureMcpForRoot(root: string): Promise<void> {
    if (mcpConnectedRoots.has(root)) return;
    mcpConnectedRoots.add(root);
    try {
      const loaded = await loadMcpConfig(host.fs, root);
      if (loaded.ok && loaded.config.servers.length > 0) {
        await tools.mcp.connectAll(loaded.config);
      }
    } catch {
      // MCP is opt-in per workspace config; failures are non-fatal.
    }
  }

  // -- the runtime bundle handed to every run -------------------------------------
  const runtimeDeps: RuntimeDeps = {
    host,
    storage,
    config,
    gateway,
    governance,
    registry: tools.registry,
    mcp: tools.mcp,
    memory,
    skillsFor,
    scratchpadFor,
    economics,
    observability,
    broker,
    policySnapshot: () => policySnapshot,
    hooks: {
      registerRunGateway(runId, gw) {
        runGateways.set(runId, gw);
      },
      unregisterRunGateway(runId) {
        runGateways.delete(runId);
      },
      onRunSettled(runId, status) {
        if (status === "paused") return; // paused runs stay live-resumable
        activeRuns.delete(runId);
      },
    },
  };

  // -- replay engine -----------------------------------------------------------------
  const replayEngine = new ReplayEngine({
    storage,
    crypto: host.crypto,
    audit: governance.audit,
    runtime: runtimeDeps,
  });

  /** The handle factory (every active run gets one). */
  const handleFor = (run: CoWorkRun): RunHandle =>
    createRunHandle(
      run,
      (runId) => api.resume(runId).then((h) => h),
      (runId) => replayEngine.replayView(runId),
    );

  /** Read events for any run (active or historical). */
  const eventsFor = async (runId: string, afterSeq = 0): Promise<RunEventsPage> => {
    const active = activeRuns.get(runId);
    if (active) return active.events(afterSeq);
    const latest = await storage.events.latestSeq(runId);
    const records =
      latest > afterSeq ? await storage.events.readRange(runId, afterSeq + 1, latest) : [];
    // SAFETY: LedgerRecord structurally extends EventEnvelope.
    return { events: records as unknown as RunEventsPage["events"], lastSeq: latest };
  };

  // -- defensive wrapper -----------------------------------------------------------
  /** Wrap an API method: unknown throws become typed EngineErrors. */
  function guard<T>(label: string, fn: () => Promise<T>): Promise<T> {
    if (closed && label !== "close") {
      return Promise.reject(new EngineError("runtime.closed", "The engine was closed"));
    }
    return fn().catch((error) => {
      if (error instanceof EngineError) throw error;
      const normalized = toEngineError(error);
      throw new EngineError(
        `runtime.${label}`,
        `${label} failed: ${normalized.message}`,
        { cause: normalized, details: normalized.details },
        { operational: true },
      );
    });
  }

  // -- the API -----------------------------------------------------------------------
  const api: CoWorkApi = {
    async createRun(input: RunConfigInput): Promise<RunHandle> {
      return guard("create_run", async () => {
        await enterprise.assertAdmission(activeRuns.size);
        const run = await CoWorkRun.startFresh(runtimeDeps, input);
        activeRuns.set(run.runId, run);
        // Lazy MCP connect for this run's workspace (best-effort).
        await ensureMcpForRoot(run.workspaceRoot);
        return handleFor(run);
      });
    },

    async listRuns(query?: { workspaceRoot?: string; statuses?: RunStatus[]; limit?: number }): Promise<RunListItem[]> {
      return guard("list_runs", async () => {
        const records = await storage.runs.list({
          ...(query?.workspaceRoot !== undefined ? { workspaceRoot: query.workspaceRoot } : {}),
          ...(query?.statuses !== undefined ? { statuses: query.statuses } : {}),
          ...(query?.limit !== undefined ? { limit: query.limit } : {}),
        });
        return records.map((record) => {
          const summary = runRecordToSummary(record);
          return {
            ...summary,
            principal: record.principal,
            parentRunId: record.parentRunId,
            tags: parseTags(record.configJson),
          };
        });
      });
    },

    async getRun(runId: string): Promise<RunHandle | null> {
      return guard("get_run", async () => {
        if (!runId || typeof runId !== "string") {
          throw new ValidationError("runtime.get_run", "runId must be a non-empty string");
        }
        const active = activeRuns.get(runId);
        if (active) return handleFor(active);
        const record = await storage.runs.get(runId);
        if (!record) return null;
        return createDetachedHandle(
          { storage, replayView: (id) => replayEngine.replayView(id) },
          runId,
          record.goal,
        );
      });
    },

    async getEvents(runId: string, afterSeq?: number): Promise<RunEventsPage> {
      return guard("get_events", async () => {
        if (!runId || typeof runId !== "string") {
          throw new ValidationError("runtime.get_events", "runId must be a non-empty string");
        }
        return eventsFor(runId, afterSeq ?? 0);
      });
    },

    async respondPermission(questionId: string, choice: import("../shared/tool").PermissionChoice): Promise<void> {
      return guard("respond_permission", async () => {
        broker.respond(questionId, choice);
      });
    },

    async pendingPermissions(runId?: string): Promise<PermissionRequest[]> {
      return guard("pending_permissions", async () =>
        runId !== undefined ? broker.pendingFor(runId) : broker.pendingAll(),
      );
    },

    async resume(runId: string): Promise<RunHandle> {
      return guard("resume", async () => {
        if (!runId || typeof runId !== "string") {
          throw new ValidationError("runtime.resume", "runId must be a non-empty string");
        }
        // Live paused run: resume in place (state is still in memory).
        const live = activeRuns.get(runId);
        if (live && live.canLiveResume()) {
          await live.liveResume();
          return handleFor(live);
        }
        const run = await resumeRun(runtimeDeps, runId);
        activeRuns.set(runId, run);
        return handleFor(run);
      });
    },

    async replay(runId: string, options?: { fromSeq?: number }): Promise<ReplayResult> {
      return guard("replay", async () => replayEngine.replay(runId, options));
    },

    async fork(runId: string, fromSeq: number, patch?: { goal?: string }): Promise<RunHandle> {
      return guard("fork", async () => {
        const run = await replayEngine.fork(runId, fromSeq, patch ?? {});
        activeRuns.set(run.runId, run);
        return handleFor(run);
      });
    },

    async governorSnapshot(): Promise<GovernorSnapshot> {
      return guard("governor_snapshot", async () => {
        const runs = [] as GovernorSnapshot["runs"];
        for (const runId of activeRuns.keys()) {
          runs.push(await economics.tick(runId));
        }
        const totals = await storage.budget.totals();
        return {
          runs,
          totals: {
            costUsd: totals.costUsd,
            inputTokens: totals.inputTokens,
            outputTokens: totals.outputTokens,
            cachedInputTokens: totals.cachedInputTokens,
          },
        };
      });
    },

    async listPolicies(options?: {
      scope?: PolicyRecordData["scope"];
      workspaceRoot?: string;
      enabledOnly?: boolean;
    }): Promise<PolicyRecordData[]> {
      return guard("list_policies", async () => storage.policies.list(options));
    },

    async upsertPolicy(input: PolicyUpsertInput): Promise<PolicyRecordData> {
      return guard("upsert_policy", async () => {
        if (!input || typeof input.name !== "string" || typeof input.source !== "string") {
          throw new ValidationError("runtime.upsert_policy", "policy upsert requires name and source");
        }
        const now = host.time.nowIso();
        const record: PolicyRecordData = {
          id: input.id ?? opaqueId("pol", (n) => host.crypto.randomBytes(n)),
          name: input.name,
          version: input.version,
          scope: input.scope,
          workspaceRoot: input.workspaceRoot ?? null,
          source: input.source,
          enabled: input.enabled ?? true,
          createdAt: now,
          updatedAt: now,
        };
        await governance.policyEngine.upsert(record); // validates by parsing
        await refreshPolicySnapshot(); // keep the sync pre-check cache warm
        return record;
      });
    },

    async listSkills(status?: import("../storage/ports").SkillRecordData["status"]) {
      return guard("list_skills", async () => skillsFor(config.defaultWorkspaceRoot).list(status));
    },

    async approveSkill(name: string, by?: string) {
      return guard("approve_skill", async () =>
        skillsFor(config.defaultWorkspaceRoot).promote(name, by ?? config.principal.label),
      );
    },

    async rejectSkill(name: string, reason: string) {
      return guard("reject_skill", async () =>
        skillsFor(config.defaultWorkspaceRoot).reject(name, reason),
      );
    },

    async proposeSkill(candidate: SkillProposalInput) {
      return guard("propose_skill", async () =>
        skillsFor(config.defaultWorkspaceRoot).propose({
          name: candidate.name,
          description: candidate.description,
          whenToUse: candidate.whenToUse,
          steps: candidate.steps,
          provenance: candidate.provenance ?? {
            runId: "manual",
          },
        }),
      );
    },

    async listMemory(scope?: MemoryListItem["scope"], limit?: number): Promise<MemoryListItem[]> {
      return guard("list_memory", async () => storage.memory.listByScope(scope ?? "workspace", limit));
    },

    async recordMemory(input: MemoryRecordInputDto): Promise<MemoryListItem> {
      return guard("record_memory", async () => memory.record(input));
    },

    async health(): Promise<HealthReport> {
      return guard("health", async () => {
        await startup;
        const checks: HealthReport["checks"] = [];
        const check = async (name: string, fn: () => Promise<string>): Promise<void> => {
          try {
            const detail = await fn();
            checks.push({ name, ok: true, detail });
          } catch (error) {
            checks.push({
              name,
              ok: false,
              detail: error instanceof Error ? error.message : String(error),
            });
          }
        };
        await check("storage", async () => {
          await storage.runs.list({ limit: 1 });
          return "run store reachable";
        });
        await check("gateway", async () => {
          const ready = gateway.providers().filter((p) => p.ready).length;
          return `${ready}/${gateway.providers().length} providers ready`;
        });
        await check("policies", async () => {
          const report = await governance.policyEngine.healthCheck();
          return report.healthy
            ? `${report.policies.length} policies parsed`
            : `unhealthy policies: ${report.report}`;
        });
        await check("skills", async () => {
          const skills = await skillsFor(config.defaultWorkspaceRoot).list();
          return `${skills.length} skill records`;
        });
        await check("memory", async () => {
          const records = await storage.memory.listByScope("workspace", 1);
          return records.length >= 0 ? "memory store reachable" : "unreachable";
        });
        await check("verifier", async () => {
          verifier.summarizeInner([]);
          return "verifier loop wired (event reader + meta miner)";
        });
        await check("permissions", async () => `${broker.size} pending question(s)`);
        await check("enterprise", async () => {
          const readiness = await enterprise.readiness();
          return `readiness ${readiness.score}% (${readiness.checks.filter((check) => check.ok).length}/${readiness.checks.length} checks)`;
        });
        return {
          ok: checks.every((c) => c.ok),
          checks,
          activeRuns: activeRuns.size,
        };
      });
    },

    async enterpriseSnapshot(activeRunsOverride?: number) {
      return guard("enterprise_snapshot", async () =>
        enterprise.snapshot(activeRunsOverride ?? activeRuns.size),
      );
    },

    async listEnterprisePacks() {
      return guard("enterprise_packs", async () => enterprise.listPacks());
    },

    async applyEnterprisePack(packId: string) {
      return guard("enterprise_apply_pack", async () => {
        if (!packId || typeof packId !== "string") {
          throw new ValidationError("runtime.enterprise_pack", "packId must be a non-empty string");
        }
        const result = await enterprise.applyPack(packId);
        await refreshPolicySnapshot();
        return result;
      });
    },

    async exportEvidence(runId: string) {
      return guard("enterprise_evidence", async () => enterprise.exportEvidence(runId));
    },

    metrics() {
      return observability.metrics.snapshot();
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      broker.close();
      for (const run of activeRuns.values()) {
        try {
          if (!run.canLiveResume()) await run.interrupt("engine closed");
        } catch {
          // Already-settled runs are fine.
        }
      }
      activeRuns.clear();
      runGateways.clear();
      await tools.mcp.disconnectAll().catch(() => undefined);
    },
  };

  return api;
}

// ---------------------------------------------------------------------------
// Composition-local helpers
// ---------------------------------------------------------------------------

/** Extract tags from a stored configJson (best-effort; absent → []). */
function parseTags(configJson: string): string[] {
  try {
    const parsed = JSON.parse(configJson) as { tags?: unknown };
    return Array.isArray(parsed.tags)
      ? parsed.tags.filter((t): t is string => typeof t === "string")
      : [];
  } catch {
    return [];
  }
}
