/**
 * EnterpriseControlPlane - tenant, quota, policy-pack and evidence services
 * layered over the engine's existing storage, governance and event ledger.
 *
 * It is deliberately not a dashboard-only object. `assertAdmission` is called
 * before every run, `applyPack` writes real policy documents into the policy
 * store, and `exportEvidence` writes a signed, hash-addressed bundle from the
 * run's actual ledger and approvals.
 */

import type { Host } from "../host/types";
import type { StoragePorts } from "../storage/ports";
import type { EngineConfig } from "../runtime/types";
import type { PolicyEngine } from "../governance/policy/engine";
import { EngineError, ValidationError } from "../shared/errors";
import { stableStringify } from "../shared/json";
import type { PolicyRecordData } from "../storage/ports";
import {
  ENTERPRISE_POLICY_PACKS,
  enterprisePack,
  type EnterprisePackDefinition,
} from "./policyPacks";
import type {
  DataClassification,
  EnterpriseAdmission,
  EnterpriseConfig,
  EnterpriseEvidenceExport,
  EnterprisePackApplyResult,
  EnterprisePolicyPack,
  EnterpriseQuotas,
  EnterpriseReadiness,
  EnterpriseReadinessCheck,
  EnterpriseRunRow,
  EnterpriseSnapshot,
  EnterpriseUsage,
} from "./types";

interface EnterpriseState {
  schema: 1;
  org: { id: string; name: string };
  workspace: { id: string; classification: DataClassification };
  quotas: EnterpriseQuotas;
  approverRoles: string[];
  installedPacks: Array<{ id: string; version: string; appliedAt: string }>;
  evidence: EnterpriseEvidenceExport[];
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_QUOTAS: EnterpriseQuotas = {
  // Matches the local workspace settings in coworkEngine/service.ts.
  maxConcurrentRuns: 8,
  dailyCostUsd: 25,
  dailyTokens: 2_000_000,
  retentionDays: 90,
};

const DEFAULT_ENTERPRISE: EnterpriseConfig = {
  orgId: "local-org",
  orgName: "Local organisation",
  workspaceId: "local-workspace",
  dataClassification: "internal",
  quotas: DEFAULT_QUOTAS,
  approverRoles: ["owner", "operator"],
};

export interface EnterpriseControlDeps {
  host: Host;
  storage: StoragePorts;
  config: EngineConfig;
  policyEngine: PolicyEngine;
}

function configFor(config: EngineConfig): EnterpriseConfig {
  const supplied = config.enterprise;
  return {
    ...DEFAULT_ENTERPRISE,
    ...(supplied ?? {}),
    quotas: { ...DEFAULT_ENTERPRISE.quotas, ...(supplied?.quotas ?? {}) },
    approverRoles: supplied?.approverRoles ?? DEFAULT_ENTERPRISE.approverRoles,
  };
}

function isClassification(value: string): value is DataClassification {
  return value === "public" || value === "internal" || value === "confidential" || value === "restricted";
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "run";
}

export class EnterpriseControlPlane {
  private readonly host: Host;
  private readonly storage: StoragePorts;
  private readonly config: EnterpriseConfig;
  private readonly engineConfig: EngineConfig;
  private readonly policyEngine: PolicyEngine;
  private readonly dir: string;
  private readonly statePath: string;
  private readonly keyPath: string;
  private readonly evidenceDir: string;
  private state: EnterpriseState | null = null;
  private key: string | null = null;
  private swept = false;

  constructor(deps: EnterpriseControlDeps) {
    this.host = deps.host;
    this.storage = deps.storage;
    this.config = configFor(deps.config);
    this.engineConfig = deps.config;
    this.policyEngine = deps.policyEngine;
    this.dir = this.config.dir ?? "/co-work/.co-work/enterprise";
    this.statePath = `${this.dir}/state.json`;
    this.keyPath = `${this.dir}/audit.key`;
    this.evidenceDir = `${this.dir}/evidence`;
  }

  private now(): string {
    return this.host.time.nowIso();
  }

  private async readJson<T>(path: string): Promise<T | null> {
    const read = await this.host.fs.readFile(path, { maxBytes: 4 * 1024 * 1024 });
    if (!read.ok) return null;
    try {
      return JSON.parse(read.content) as T;
    } catch {
      return null;
    }
  }

  private async ensureState(): Promise<EnterpriseState> {
    if (this.state) return this.state;
    await this.host.fs.mkdir(this.dir, { recursive: true });
    await this.host.fs.mkdir(this.evidenceDir, { recursive: true });
    const existing = await this.readJson<EnterpriseState>(this.statePath);
    if (existing && existing.schema === 1) {
      this.state = existing;
      await this.sweepEvidence(existing);
      return this.state;
    }
    const now = this.now();
    this.state = {
      schema: 1,
      org: { id: this.config.orgId, name: this.config.orgName },
      workspace: { id: this.config.workspaceId, classification: this.config.dataClassification },
      quotas: { ...this.config.quotas },
      approverRoles: [...this.config.approverRoles],
      installedPacks: [],
      evidence: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.saveState(this.state);
    return this.state;
  }

  /**
   * Remove evidence bundles past the organisation's retention window. Runs,
   * approvals and events stay in their own stores; only the exported copies
   * (and their signatures) age out. The sweep runs once per process after the
   * state is loaded.
   */
  private async sweepEvidence(state: EnterpriseState): Promise<void> {
    if (this.swept) return;
    this.swept = true;
    const days = state.quotas.retentionDays;
    if (!Number.isFinite(days) || days <= 0) return;
    const cutoff = Date.parse(this.now()) - days * 24 * 60 * 60 * 1000;
    const keep: EnterpriseEvidenceExport[] = [];
    let removed = 0;
    for (const entry of state.evidence) {
      if (Date.parse(entry.createdAt) >= cutoff) {
        keep.push(entry);
        continue;
      }
      await this.host.fs.rm(entry.path, {});
      await this.host.fs.rm(`${entry.path}.sig.json`, {});
      removed += 1;
    }
    if (removed > 0) {
      state.evidence = keep;
      state.updatedAt = this.now();
      await this.host.fs.writeFile(this.statePath, JSON.stringify(state, null, 2), { createDirs: true });
      this.state = state;
    }
  }

  private async saveState(state: EnterpriseState): Promise<void> {
    state.updatedAt = this.now();
    this.state = state;
    await this.host.fs.writeFile(this.statePath, JSON.stringify(state, null, 2), {
      createDirs: true,
    });
  }

  private async auditKey(): Promise<string> {
    if (this.key) return this.key;
    const existing = await this.host.fs.readFile(this.keyPath);
    if (existing.ok && existing.content.trim()) {
      this.key = existing.content.trim();
      return this.key;
    }
    const bytes = this.host.crypto.randomBytes(32);
    const key = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    await this.host.fs.writeFile(this.keyPath, key, { createDirs: true });
    this.key = key;
    return key;
  }

  private todayKey(): string {
    return this.now().slice(0, 10);
  }

  private async usage(activeRuns: number): Promise<EnterpriseUsage> {
    const runs = await this.storage.runs.list({ limit: 5000 });
    const today = this.todayKey();
    const todayRuns = runs.filter((run) => run.createdAt.slice(0, 10) === today);
    let costTodayUsd = 0;
    let tokensToday = 0;
    for (const run of todayRuns) {
      costTodayUsd += run.costUsd;
      const entries = await this.storage.budget.entriesByRun(run.runId);
      for (const entry of entries) {
        if (entry.at.slice(0, 10) !== today) continue;
        tokensToday += entry.inputTokens + entry.outputTokens;
      }
    }
    let costTotalUsd = 0;
    let tokensTotal = 0;
    for (const run of runs) {
      costTotalUsd += run.costUsd;
      const entries = await this.storage.budget.entriesByRun(run.runId);
      for (const entry of entries) {
        tokensTotal += entry.inputTokens + entry.outputTokens;
      }
    }
    const completed = runs.filter((run) => run.status === "completed").length;
    const failed = runs.filter((run) => run.status === "failed").length;
    const finished = runs.filter((run) => run.endedAt !== null);
    const totalDuration = finished.reduce(
      (sum, run) => sum + Math.max(0, Date.parse(run.endedAt!) - Date.parse(run.createdAt)),
      0,
    );
    const pending = await this.storage.approvals.pending();
    return {
      activeRuns,
      runsToday: todayRuns.length,
      runsTotal: runs.length,
      completedRuns: completed,
      failedRuns: failed,
      successRate: completed + failed === 0 ? 0 : Math.round((completed / (completed + failed)) * 100),
      averageDurationMs: finished.length === 0 ? 0 : Math.round(totalDuration / finished.length),
      costTodayUsd: Math.round(costTodayUsd * 1_000_000) / 1_000_000,
      tokensToday,
      costTotalUsd: Math.round(costTotalUsd * 1_000_000) / 1_000_000,
      tokensTotal,
      pendingApprovals: pending.length,
    };
  }

  async assertAdmission(activeRuns: number): Promise<EnterpriseAdmission> {
    const state = await this.ensureState();
    const quotas = state.quotas;
    const usage = await this.usage(activeRuns);
    if (quotas.maxConcurrentRuns > 0 && usage.activeRuns >= quotas.maxConcurrentRuns) {
      throw new EngineError(
        "enterprise.quota_concurrent",
        `The ${state.org.name} workspace allows ${quotas.maxConcurrentRuns} concurrent Work run(s). Wait for one to finish or raise the quota.`,
        { activeRuns: usage.activeRuns, maxConcurrentRuns: quotas.maxConcurrentRuns },
      );
    }
    if (quotas.dailyCostUsd > 0 && usage.costTodayUsd >= quotas.dailyCostUsd) {
      throw new EngineError(
        "enterprise.quota_cost",
        `Today's Work model spend ($${usage.costTodayUsd.toFixed(4)}) has reached the ${state.org.name} daily ceiling of $${quotas.dailyCostUsd.toFixed(2)}.`,
        { costTodayUsd: usage.costTodayUsd, dailyCostUsd: quotas.dailyCostUsd },
      );
    }
    if (quotas.dailyTokens > 0 && usage.tokensToday >= quotas.dailyTokens) {
      throw new EngineError(
        "enterprise.quota_tokens",
        `Today's Work token usage (${usage.tokensToday}) has reached the ${state.org.name} daily ceiling of ${quotas.dailyTokens}.`,
        { tokensToday: usage.tokensToday, dailyTokens: quotas.dailyTokens },
      );
    }
    return {
      ok: true,
      activeRuns: usage.activeRuns,
      costTodayUsd: usage.costTodayUsd,
      tokensToday: usage.tokensToday,
    };
  }

  async readiness(): Promise<EnterpriseReadiness> {
    const state = await this.ensureState();
    const checks: EnterpriseReadinessCheck[] = [];
    const push = (
      id: string,
      label: string,
      ok: boolean,
      detail: string,
      critical = false,
      weight = 1,
    ): void => {
      checks.push({ id, label, ok, detail, critical, weight });
    };

    const policies = await this.storage.policies.list();
    const enabled = policies.filter((policy) => policy.enabled);
    push(
      "policy-store",
      "Policy store reachable",
      true,
      `${policies.length} policies, ${enabled.length} enabled.`,
      true,
      1,
    );
    const installed = state.installedPacks.length > 0;
    push(
      "policy-packs",
      "Enterprise policy pack applied",
      installed,
      installed
        ? `${state.installedPacks.length} pack(s) applied.`
        : "No enterprise policy pack has been applied yet.",
      true,
      2,
    );
    const confinement = enabled.some(
      (policy) =>
        /workspace/i.test(policy.name) ||
        policy.source.includes("outside workspace") ||
        policy.source.includes("ent-least-privilege"),
    );
    push(
      "isolation",
      "Workspace isolation rule",
      confinement,
      confinement ? "A workspace-confinement policy is active." : "No workspace-confinement policy is active.",
      true,
      2,
    );
    const key = await this.host.fs.readFile(this.keyPath);
    const hasKey = key.ok && key.content.trim().length >= 32;
    push(
      "audit-key",
      "Evidence signing key",
      hasKey,
      hasKey ? "Local HMAC evidence key present." : "No evidence signing key; export an evidence bundle to create one.",
      true,
      1,
    );
    const evidenceDir = await this.host.fs.mkdir(this.evidenceDir, { recursive: true });
    push(
      "evidence-dir",
      "Evidence store writable",
      evidenceDir.ok,
      evidenceDir.ok ? this.evidenceDir : evidenceDir.message ?? "The evidence directory is not writable.",
      false,
      1,
    );
    const quotaOk = state.quotas.maxConcurrentRuns > 0 && state.quotas.dailyCostUsd > 0;
    push(
      "quotas",
      "Budget and concurrency ceilings",
      quotaOk,
      quotaOk
        ? `${state.quotas.maxConcurrentRuns} concurrent, $${state.quotas.dailyCostUsd}/day, ${state.quotas.dailyTokens} tokens/day.`
        : "A concurrency or daily cost ceiling is unset.",
      true,
      1,
    );
    const approvers = state.approverRoles.filter(Boolean);
    push(
      "approvals",
      "Approval route",
      approvers.length > 0,
      approvers.length > 0 ? `Approver roles: ${approvers.join(", ")}.` : "No approver role is configured.",
      false,
      1,
    );
    const egressHosts = this.engineConfig.egress?.allowedHosts ?? [];
    push(
      "egress",
      "Egress allowlist",
      egressHosts.length > 0,
      egressHosts.length > 0 ? `${egressHosts.length} allowed host(s).` : "No egress host is allowed.",
      false,
      1,
    );
    push(
      "classification",
      "Workspace classification",
      isClassification(state.workspace.classification),
      `Classification: ${state.workspace.classification}.`,
      false,
      1,
    );
    push(
      "retention",
      "Evidence retention",
      state.quotas.retentionDays > 0,
      state.quotas.retentionDays > 0 ? `${state.quotas.retentionDays} day(s).` : "Retention is disabled.",
      false,
      1,
    );
    const hasEvidence = state.evidence.length > 0;
    const terminalRuns = (await this.storage.runs.list({ limit: 1 })).length > 0;
    push(
      "evidence",
      "Evidence exported",
      hasEvidence || !terminalRuns,
      hasEvidence ? `${state.evidence.length} bundle(s) exported.` : "No evidence bundle has been exported yet.",
      false,
      1,
    );

    const totalWeight = checks.reduce((sum, check) => sum + check.weight, 0);
    const passedWeight = checks
      .filter((check) => check.ok)
      .reduce((sum, check) => sum + check.weight, 0);
    const score = totalWeight === 0 ? 0 : Math.round((passedWeight / totalWeight) * 100);
    const critical = checks.filter((check) => check.critical);
    return {
      ok: critical.every((check) => check.ok) && score >= 70,
      score,
      checks,
      generatedAt: this.now(),
    };
  }

  async snapshot(activeRuns: number): Promise<EnterpriseSnapshot> {
    const state = await this.ensureState();
    const usage = await this.usage(activeRuns);
    const policies = await this.storage.policies.list();
    const runs = await this.storage.runs.list({ limit: 12 });
    const recentRuns: EnterpriseRunRow[] = [];
    for (const run of runs) {
      const pending = await this.storage.approvals.pending(run.runId);
      recentRuns.push({
        runId: run.runId,
        goal: run.goal,
        status: run.status,
        createdAt: run.createdAt,
        endedAt: run.endedAt,
        costUsd: run.costUsd,
        events: await this.storage.events.latestSeq(run.runId),
        pendingApprovals: pending.length,
      });
    }
    const readiness = await this.readiness();
    return {
      schema: 1,
      org: state.org,
      workspace: {
        id: state.workspace.id,
        root: this.engineConfig.defaultWorkspaceRoot,
        classification: state.workspace.classification,
      },
      quotas: state.quotas,
      usage,
      policies: {
        total: policies.length,
        enabled: policies.filter((policy) => policy.enabled).length,
        packsApplied: state.installedPacks.length,
      },
      evidence: {
        exports: state.evidence.length,
        lastExportedAt: state.evidence.length
          ? state.evidence[state.evidence.length - 1]!.createdAt
          : null,
      },
      readiness,
      recentRuns,
      generatedAt: this.now(),
    };
  }

  async listPacks(): Promise<EnterprisePolicyPack[]> {
    const state = await this.ensureState();
    return ENTERPRISE_POLICY_PACKS.map((pack) => {
      const installed = state.installedPacks.find((entry) => entry.id === pack.id);
      return {
        id: pack.id,
        name: pack.name,
        description: pack.description,
        version: pack.version,
        installed: Boolean(installed),
        installedAt: installed?.appliedAt ?? null,
        policyNames: pack.policies.map((policy) => policy.name),
      };
    });
  }

  async applyPack(packId: string): Promise<EnterprisePackApplyResult> {
    const pack = enterprisePack(packId);
    if (!pack) throw new ValidationError("enterprise.pack", `Unknown enterprise policy pack "${packId}".`);
    const state = await this.ensureState();
    const applied: string[] = [];
    const skipped: string[] = [];
    const now = this.now();
    for (const policy of pack.policies) {
      const existing = (await this.storage.policies.list()).find((entry) => entry.name === policy.name);
      if (existing && existing.version > 1) {
        skipped.push(policy.name);
        continue;
      }
      const record: PolicyRecordData = {
        id: existing?.id ?? `ent_${pack.id}_${policy.name}`.slice(0, 120),
        name: policy.name,
        version: 1,
        scope: "org",
        workspaceRoot: null,
        source: policy.source,
        enabled: true,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await this.policyEngine.upsert(record);
      applied.push(policy.name);
    }
    const entry = { id: pack.id, version: pack.version, appliedAt: now };
    const without = state.installedPacks.filter((item) => item.id !== pack.id);
    state.installedPacks = [...without, entry];
    await this.saveState(state);
    return { packId: pack.id, applied, skipped, appliedAt: now };
  }

  async exportEvidence(runId: string): Promise<EnterpriseEvidenceExport> {
    if (!runId || typeof runId !== "string") {
      throw new ValidationError("enterprise.evidence", "runId must be a non-empty string.");
    }
    const state = await this.ensureState();
    const run = await this.storage.runs.get(runId);
    if (!run) throw new EngineError("enterprise.run_not_found", `No run record for "${runId}".`, { runId });
    const events = await this.storage.events.readRange(runId, 1, Number.MAX_SAFE_INTEGER);
    const approvals = await this.storage.approvals.listByRun(runId);
    const budget = await this.storage.budget.entriesByRun(runId);
    const artifacts = await this.storage.artifacts.listByRun(runId);
    const policies = await this.storage.policies.list();
    const key = await this.auditKey();
    const created = this.now();
    const bundle = {
      schema: "selfimpulse.cowork.evidence/v1",
      exportedAt: created,
      org: state.org,
      workspace: {
        id: state.workspace.id,
        root: this.engineConfig.defaultWorkspaceRoot,
        classification: state.workspace.classification,
      },
      run,
      events,
      approvals: approvals.map((approval) => ({
        questionId: approval.questionId,
        tool: approval.tool,
        riskLevel: approval.riskLevel,
        consequence: approval.consequence,
        options: approval.options,
        status: approval.status,
        choice: approval.choice,
        createdAt: approval.createdAt,
        answeredAt: approval.answeredAt,
        argsDigest: this.host.crypto.sha256Hex(approval.argsJson),
      })),
      budget,
      artifacts: artifacts.map((artifact) => ({
        key: artifact.key,
        ref: artifact.ref,
        bytes: artifact.bytes,
        digest: artifact.digest,
        createdAt: artifact.createdAt,
      })),
      policies: policies.map((policy) => ({
        name: policy.name,
        version: policy.version,
        scope: policy.scope,
        workspaceRoot: policy.workspaceRoot,
        enabled: policy.enabled,
        sourceDigest: this.host.crypto.sha256Hex(policy.source),
      })),
      counts: {
        events: events.length,
        approvals: approvals.length,
        artifacts: artifacts.length,
        policies: policies.length,
      },
    };
    const canonical = stableStringify(bundle);
    const sha256 = this.host.crypto.sha256Hex(canonical);
    const signature = this.host.crypto.hmacSha256Hex(key, sha256);
    const stamp = created.replace(/[:.]/g, "-");
    const path = `${this.evidenceDir}/${safeSegment(runId)}-${stamp}.json`;
    const write = await this.host.fs.writeFile(path, JSON.stringify(bundle, null, 2), {
      createDirs: true,
    });
    if (!write.ok) throw new EngineError("enterprise.evidence_write", `Could not write evidence: ${write.message}`);
    const bytes = write.bytes;
    await this.host.fs.writeFile(
      `${path}.sig.json`,
      JSON.stringify(
        {
          schema: "selfimpulse.cowork.evidence-signature/v1",
          algorithm: "sha256+hmac-sha256",
          keyId: "local-hmac-v1",
          sha256,
          signature,
          signedAt: created,
        },
        null,
        2,
      ),
    );
    const result: EnterpriseEvidenceExport = {
      runId,
      path,
      sha256,
      signature,
      signingKeyId: "local-hmac-v1",
      bytes,
      createdAt: created,
      eventCount: events.length,
      approvalCount: approvals.length,
      artifactCount: artifacts.length,
      policyCount: policies.length,
    };
    state.evidence = [...state.evidence.filter((entry) => entry.runId !== runId), result].slice(-500);
    await this.saveState(state);
    return result;
  }
}

export { DEFAULT_ENTERPRISE, DEFAULT_QUOTAS };
export type { EnterprisePackDefinition };

