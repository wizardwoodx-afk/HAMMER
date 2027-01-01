/**
 * In-memory storage — the default `StoragePorts` implementation.
 *
 * Used by headless composition, replay sandboxes, and the engine's own
 * self-verification. Not durable: restarting the shell loses it. Production
 * binds the durable adapter provided by the desktop shell.
 *
 * Concurrency: single-process synchronous maps. The engine guarantees only
 * one orchestrator writes per run (durable execution rule), so no locks.
 */

import { StorageError } from "../shared/errors";
import { fnv1a } from "../shared/ids";
import type { EventSink, LedgerRecord } from "../events/ledger";
import type { PermissionChoice, PermissionQuestion } from "../shared/tool";
import type { BudgetEntryRecord } from "../shared/gateway";
import type { CheckpointRecord, RunStatus } from "../shared/run";
import type {
  ApprovalRecordData,
  ApprovalStore,
  ArtifactRecord,
  ArtifactStore,
  BudgetStore,
  CheckpointStore,
  EventStore,
  MemoryRecordData,
  MemoryStore,
  PolicyRecordData,
  PolicyStore,
  RedactionEntryData,
  RedactionVaultStore,
  RunRecord,
  RunStore,
  SessionRecordData,
  SessionStore,
  SkillRecordData,
  SkillStore,
  StoragePorts,
} from "./ports";


// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

class MemoryRunStore implements RunStore {
  private readonly map = new Map<string, RunRecord>();

  async upsert(record: RunRecord): Promise<void> {
    this.map.set(record.runId, { ...record });
  }

  async get(runId: string): Promise<RunRecord | null> {
    return this.map.get(runId) ?? null;
  }

  async list(options?: { workspaceRoot?: string; limit?: number; statuses?: RunStatus[] }): Promise<RunRecord[]> {
    let out = Array.from(this.map.values());
    if (options?.workspaceRoot) out = out.filter((r) => r.workspaceRoot === options.workspaceRoot);
    if (options?.statuses?.length) out = out.filter((r) => options.statuses!.includes(r.status));
    out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return out.slice(0, options?.limit ?? 50);
  }

  async setStatus(
    runId: string,
    status: RunStatus,
    patch: Partial<Pick<RunRecord, "endedAt" | "answer" | "failure" | "costUsd">>,
  ): Promise<void> {
    const rec = this.map.get(runId);
    if (!rec) return;
    rec.status = status;
    rec.updatedAt = new Date().toISOString();
    if (patch.endedAt !== undefined) rec.endedAt = patch.endedAt;
    if (patch.answer !== undefined) rec.answer = patch.answer;
    if (patch.failure !== undefined) rec.failure = patch.failure;
    if (patch.costUsd !== undefined) rec.costUsd = patch.costUsd;
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

class MemoryEventStore implements EventStore {
  private readonly byRun = new Map<string, LedgerRecord[]>();

  private ensure(runId: string): LedgerRecord[] {
    let list = this.byRun.get(runId);
    if (!list) {
      list = [];
      this.byRun.set(runId, list);
    }
    return list;
  }

  sinkFor(runId: string): EventSink {
    const list = this.ensure(runId);
    return {
      write: async (record) => {
        list.push(record);
      },
      latestSeq: async () => (list.length ? list[list.length - 1]!.seq : 0),
      readRange: async (from, to) => list.filter((r) => r.seq >= from && r.seq <= to),
    };
  }

  async latestSeq(runId: string): Promise<number> {
    const list = this.byRun.get(runId);
    return list && list.length ? list[list.length - 1]!.seq : 0;
  }

  async readRange(runId: string, fromSeq: number, toSeq: number): Promise<LedgerRecord[]> {
    const list = this.byRun.get(runId);
    if (!list) return [];
    return list.filter((r) => r.seq >= fromSeq && r.seq <= toSeq);
  }

  async headHash(runId: string): Promise<string | null> {
    const list = this.byRun.get(runId);
    return list && list.length ? list[list.length - 1]!.hash : null;
  }
}

// ---------------------------------------------------------------------------
// Memory / skills / policies
// ---------------------------------------------------------------------------

class MemoryMemoryStore implements MemoryStore {
  private readonly map = new Map<string, MemoryRecordData>();

  async record(data: MemoryRecordData): Promise<void> {
    this.map.set(data.id, { ...data });
  }

  async get(id: string): Promise<MemoryRecordData | null> {
    return this.map.get(id) ?? null;
  }

  async listByScope(scope: MemoryRecordData["scope"], limit = 100): Promise<MemoryRecordData[]> {
    return Array.from(this.map.values())
      .filter((m) => m.scope === scope)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit);
  }

  async listWithEmbeddings(scope?: MemoryRecordData["scope"]): Promise<MemoryRecordData[]> {
    return Array.from(this.map.values()).filter(
      (m) => m.embedding !== null && (scope === undefined || m.scope === scope),
    );
  }

  async remove(id: string): Promise<boolean> {
    return this.map.delete(id);
  }
}

class MemorySkillStore implements SkillStore {
  private readonly map = new Map<string, SkillRecordData>();

  async upsert(data: SkillRecordData): Promise<void> {
    this.map.set(data.name, { ...data });
  }

  async get(name: string): Promise<SkillRecordData | null> {
    return this.map.get(name) ?? null;
  }

  async list(status?: SkillRecordData["status"]): Promise<SkillRecordData[]> {
    const all = Array.from(this.map.values()).sort((a, b) => (a.name < b.name ? -1 : 1));
    return status ? all.filter((s) => s.status === status) : all;
  }

  async setStatus(name: string, status: SkillRecordData["status"]): Promise<void> {
    const s = this.map.get(name);
    if (s) {
      s.status = status;
      s.updatedAt = new Date().toISOString();
    }
  }
}

class MemoryPolicyStore implements PolicyStore {
  private readonly map = new Map<string, PolicyRecordData>();

  async upsert(data: PolicyRecordData): Promise<void> {
    this.map.set(data.id, { ...data });
  }

  async list(options?: { scope?: PolicyRecordData["scope"]; workspaceRoot?: string; enabledOnly?: boolean }): Promise<PolicyRecordData[]> {
    return Array.from(this.map.values())
      .filter((p) => (options?.scope ? p.scope === options.scope : true))
      .filter((p) => (options?.workspaceRoot ? p.scope === "workspace" && p.workspaceRoot === options.workspaceRoot : true))
      .filter((p) => (options?.enabledOnly ? p.enabled : true))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  async remove(id: string): Promise<boolean> {
    return this.map.delete(id);
  }
}

// ---------------------------------------------------------------------------
// Checkpoints / approvals
// ---------------------------------------------------------------------------

type CheckpointRow = CheckpointRecord & { content: Record<string, string> };

class MemoryCheckpointStore implements CheckpointStore {
  private readonly map = new Map<string, CheckpointRow>();

  async create(data: CheckpointRow): Promise<void> {
    this.map.set(data.id, { ...data, content: { ...data.content } });
  }

  async listByRun(runId: string): Promise<CheckpointRow[]> {
    return Array.from(this.map.values())
      .filter((c) => c.runId === runId)
      .sort((a, b) => (a.at < b.at ? -1 : 1));
  }

  async get(id: string): Promise<CheckpointRow | null> {
    return this.map.get(id) ?? null;
  }
}

class MemoryApprovalStore implements ApprovalStore {
  private readonly map = new Map<string, ApprovalRecordData>();

  async create(question: PermissionQuestion & { argsJson: string }): Promise<void> {
    this.map.set(question.questionId, {
      questionId: question.questionId,
      runId: question.runId,
      tool: question.tool,
      argsJson: question.argsJson,
      riskLevel: String(question.riskLevel),
      consequence: question.consequence,
      options: question.options,
      status: "pending",
      choice: null,
      createdAt: new Date().toISOString(),
      answeredAt: null,
    });
  }

  async resolve(questionId: string, choice: PermissionChoice, at: string): Promise<ApprovalRecordData | null> {
    const rec = this.map.get(questionId);
    if (!rec) return null;
    rec.status = "answered";
    rec.choice = choice;
    rec.answeredAt = at;
    return rec;
  }

  async get(questionId: string): Promise<ApprovalRecordData | null> {
    return this.map.get(questionId) ?? null;
  }

  async listByRun(runId: string): Promise<ApprovalRecordData[]> {
    return Array.from(this.map.values()).filter((a) => a.runId === runId);
  }

  async pending(runId?: string): Promise<ApprovalRecordData[]> {
    return Array.from(this.map.values()).filter(
      (a) => a.status === "pending" && (runId === undefined || a.runId === runId),
    );
  }
}

// ---------------------------------------------------------------------------
// Budget / vault / sessions / artifacts
// ---------------------------------------------------------------------------

class MemoryBudgetStore implements BudgetStore {
  private readonly entries: BudgetEntryRecord[] = [];

  async append(entry: BudgetEntryRecord): Promise<void> {
    this.entries.push({ ...entry });
  }

  async entriesByRun(runId: string): Promise<BudgetEntryRecord[]> {
    return this.entries.filter((e) => e.runId === runId);
  }

  async totals(runId?: string): Promise<{ costUsd: number; inputTokens: number; outputTokens: number; cachedInputTokens: number }> {
    const rows = runId ? this.entries.filter((e) => e.runId === runId) : this.entries;
    let costUsd = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    for (const r of rows) {
      costUsd += r.costUsd;
      inputTokens += r.inputTokens;
      outputTokens += r.outputTokens;
      cachedInputTokens += r.cachedInputTokens;
    }
    return { costUsd, inputTokens, outputTokens, cachedInputTokens };
  }
}

class MemoryRedactionVault implements RedactionVaultStore {
  private readonly map = new Map<string, RedactionEntryData>();

  async put(entry: RedactionEntryData): Promise<void> {
    this.map.set(entry.placeholder, { ...entry });
  }

  async reveal(placeholder: string): Promise<RedactionEntryData | null> {
    return this.map.get(placeholder) ?? null;
  }

  async listByRun(runId: string): Promise<RedactionEntryData[]> {
    return Array.from(this.map.values()).filter((e) => e.runId === runId);
  }
}

class MemorySessionStore implements SessionStore {
  private readonly map = new Map<string, SessionRecordData>();

  async create(data: SessionRecordData): Promise<void> {
    this.map.set(data.id, { ...data, meta: { ...data.meta } });
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecordData | null> {
    for (const s of this.map.values()) {
      if (s.tokenHash === tokenHash) return s;
    }
    return null;
  }

  async touch(id: string, at: string): Promise<void> {
    const s = this.map.get(id);
    if (s) s.lastSeenAt = at;
  }

  async expire(id: string): Promise<void> {
    const s = this.map.get(id);
    if (s) s.expiresAt = atIsoInPast();
  }
}

function atIsoInPast(): string {
  return new Date(0).toISOString();
}

class MemoryArtifactStore implements ArtifactStore {
  private readonly map = new Map<string, ArtifactRecord>();
  private readonly contents = new Map<string, string>();

  async write(runId: string, key: string, content: string): Promise<ArtifactRecord> {
    const ref = `artifacts/${runId}/${key}`;
    const record: ArtifactRecord = {
      runId,
      key,
      ref,
      bytes: content.length,
      digest: digestOf(content),
      createdAt: new Date().toISOString(),
    };
    this.map.set(ref, record);
    this.contents.set(ref, content);
    return record;
  }

  async read(ref: string): Promise<{ content: string; record: ArtifactRecord } | null> {
    const record = this.map.get(ref);
    if (!record) return null;
    const content = this.contents.get(ref);
    if (content === undefined) {
      throw new StorageError(`Artifact content missing for ${ref}`);
    }
    return { content, record };
  }

  async listByRun(runId: string): Promise<ArtifactRecord[]> {
    return Array.from(this.map.values()).filter((a) => a.runId === runId);
  }
}

function digestOf(content: string): string {
  return fnv1a(content).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------------------
// Aggregate
// ---------------------------------------------------------------------------

/** Build a fully wired in-memory StoragePorts. */
export function createInMemoryStorage(): StoragePorts {
  return {
    runs: new MemoryRunStore(),
    events: new MemoryEventStore(),
    memory: new MemoryMemoryStore(),
    skills: new MemorySkillStore(),
    policies: new MemoryPolicyStore(),
    checkpoints: new MemoryCheckpointStore(),
    approvals: new MemoryApprovalStore(),
    budget: new MemoryBudgetStore(),
    redactionVault: new MemoryRedactionVault(),
    sessions: new MemorySessionStore(),
    artifacts: new MemoryArtifactStore(),
  };
}
