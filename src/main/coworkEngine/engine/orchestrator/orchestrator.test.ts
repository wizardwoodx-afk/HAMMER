import { describe, expect, it } from 'vitest';
import { createOrchestrator, createScheduler } from './index';
import { createRecovery, type RecoverableMissionRecord } from './recovery';
import { detectCycle, topologicalOrder } from './taskGraph';
import { scoreOutcome } from './reflection';
import type {
  CompletionPort,
  DigestPort,
  HandoffTicketRecord,
  MandateRecord,
  MissionRecord,
  MissionTaskRecord,
  OrchestratorDeps,
  OrchestratorStore,
  ReflectionRecord,
  Result,
} from './types';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function cloneTask(record: MissionTaskRecord): MissionTaskRecord {
  return { ...record, dependsOn: [...record.dependsOn], payload: { ...record.payload }, result: { ...record.result } };
}

class FakeStore implements OrchestratorStore {
  readonly missions = new Map<string, MissionRecord>();
  readonly tasks = new Map<string, MissionTaskRecord>();
  readonly reflections = new Map<string, ReflectionRecord>();
  readonly mandates = new Map<string, MandateRecord>();
  readonly tickets = new Map<string, HandoffTicketRecord>();

  async createMission(record: MissionRecord): Promise<MissionRecord> {
    this.missions.set(record.id, { ...record });
    return { ...record };
  }
  async getMission(id: string): Promise<MissionRecord | null> {
    return this.missions.get(id) ?? null;
  }
  async listMissions(filter: { status?: MissionRecord['status']; limit?: number }): Promise<MissionRecord[]> {
    let rows = [...this.missions.values()];
    if (filter.status !== undefined) rows = rows.filter((m) => m.status === filter.status);
    if (filter.limit !== undefined) rows = rows.slice(0, filter.limit);
    return rows.map((m) => ({ ...m }));
  }
  async updateMission(id: string, patch: Partial<MissionRecord>): Promise<MissionRecord> {
    const current = this.missions.get(id);
    if (current === undefined) throw new Error(`missing mission ${id}`);
    const next = { ...current, ...patch };
    this.missions.set(id, next);
    return next;
  }
  async createTask(record: MissionTaskRecord): Promise<MissionTaskRecord> {
    this.tasks.set(record.id, cloneTask(record));
    return cloneTask(record);
  }
  async getTask(id: string): Promise<MissionTaskRecord | null> {
    const found = this.tasks.get(id);
    return found === undefined ? null : cloneTask(found);
  }
  async listTasks(missionId: string): Promise<MissionTaskRecord[]> {
    return [...this.tasks.values()].filter((t) => t.missionId === missionId).map(cloneTask);
  }
  async updateTask(id: string, patch: Partial<MissionTaskRecord>): Promise<MissionTaskRecord> {
    const current = this.tasks.get(id);
    if (current === undefined) throw new Error(`missing task ${id}`);
    const next = cloneTask({ ...current, ...patch });
    this.tasks.set(id, next);
    return cloneTask(next);
  }
  async createReflection(record: ReflectionRecord): Promise<ReflectionRecord> {
    this.reflections.set(record.id, { ...record });
    return { ...record };
  }
  async listReflections(missionId: string): Promise<ReflectionRecord[]> {
    return [...this.reflections.values()].filter((r) => r.missionId === missionId).map((r) => ({ ...r }));
  }
  async getMandate(id: string): Promise<MandateRecord | null> {
    return this.mandates.get(id) ?? null;
  }
  async listMandates(missionId: string): Promise<MandateRecord[]> {
    return [...this.mandates.values()].filter((m) => m.missionId === missionId).map((m) => ({ ...m }));
  }
  async saveMandate(record: MandateRecord): Promise<MandateRecord> {
    this.mandates.set(record.id, { ...record });
    return { ...record };
  }
  async getTicket(id: string): Promise<HandoffTicketRecord | null> {
    return this.tickets.get(id) ?? null;
  }
  async listTickets(): Promise<HandoffTicketRecord[]> {
    return [...this.tickets.values()].map((t) => ({ ...t }));
  }
  async saveTicket(record: HandoffTicketRecord): Promise<HandoffTicketRecord> {
    this.tickets.set(record.id, { ...record });
    return { ...record };
  }
}

const fakeDigest: DigestPort = {
  hash(text: string): string {
    let h = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `d${(h >>> 0).toString(16)}`;
  },
  equals(left: string, right: string): boolean {
    return left === right;
  },
};

const fakeLlm: CompletionPort = {
  async complete() {
    return {
      ok: true as const,
      value: {
        content: 'One. Two. Three. Four. Five.',
        usage: { tokensIn: 10, tokensOut: 8, costUsdMicros: 0, model: 'fake' },
        model: 'fake',
      },
    };
  },
};

interface Harness {
  readonly store: FakeStore;
  readonly deps: OrchestratorDeps;
  readonly orch: ReturnType<typeof createOrchestrator>;
  setNow(iso: string): void;
  now(): string;
}

function harness(options?: { llm?: CompletionPort }): Harness {
  const store = new FakeStore();
  let clock = '2026-01-01T00:00:00.000Z';
  let sequence = 0;
  const deps: OrchestratorDeps = {
    store,
    clock: () => clock,
    newId: (prefix) => `${prefix}_${++sequence}`,
    digest: fakeDigest,
    ...(options?.llm !== undefined ? { llm: options.llm } : {}),
  };
  return {
    store,
    deps,
    orch: createOrchestrator(deps),
    setNow: (iso) => { clock = iso; },
    now: () => clock,
  };
}

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

async function activeMission(h: Harness, title = 'Objective'): Promise<string> {
  const created = unwrap(await h.orch.missions.create({ title, objective: 'Deliver the objective' }));
  unwrap(await h.orch.missions.activate(created.id));
  return created.id;
}

async function addTask(h: Harness, missionId: string, title: string, dependsOn: string[] = []) {
  return unwrap(await h.orch.tasks.addTask({ missionId, title, dependsOn }));
}

const noSpawner = async () => ({ ok: false as const, error: { code: 'INTERNAL' as const, message: 'unused', retryable: true, details: undefined } });

// ---------------------------------------------------------------------------
// Pure graph algorithms
// ---------------------------------------------------------------------------

describe('graph algorithms', () => {
  it('returns null for an acyclic dependency graph', () => {
    expect(detectCycle([
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['a', 'b'] },
    ])).toBeNull();
  });

  it('reports the circular path when a cycle exists', () => {
    const cycle = detectCycle([
      { id: 'a', dependsOn: ['b'] },
      { id: 'b', dependsOn: ['c'] },
      { id: 'c', dependsOn: ['a'] },
    ]);
    expect(cycle).not.toBeNull();
    expect(cycle?.[0]).toBe(cycle?.[cycle.length - 1]);
  });

  it('orders dependencies before their dependents', () => {
    const order = topologicalOrder([
      { id: 'c', dependsOn: ['a', 'b'] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'a', dependsOn: [] },
    ]);
    expect(order).not.toBeNull();
    expect(order?.indexOf('a')).toBeLessThan(order?.indexOf('b') ?? 0);
    expect(order?.indexOf('b')).toBeLessThan(order?.indexOf('c') ?? 0);
  });
});

// ---------------------------------------------------------------------------
// Task graph
// ---------------------------------------------------------------------------

describe('task graph', () => {
  it('rejects a dependency that belongs to another mission', async () => {
    const h = harness();
    const mission = await activeMission(h);
    const other = await activeMission(h, 'Other');
    const foreign = await addTask(h, other, 'Foreign');
    const result = await h.orch.tasks.addTask({ missionId: mission, title: 'Bad', dependsOn: [foreign.id] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('MISSION_TASK_NOT_FOUND');
  });

  it('rejects an insert when the stored graph already contains a cycle', async () => {
    const h = harness();
    const mission = await activeMission(h);
    const a = await addTask(h, mission, 'A');
    const b = await addTask(h, mission, 'B', [a.id]);
    await h.store.updateTask(a.id, { dependsOn: [b.id] });
    const result = await h.orch.tasks.addTask({ missionId: mission, title: 'C' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('MISSION_CYCLE_DETECTED');
  });

  it('promotes a dependent when its dependency succeeds', async () => {
    const h = harness();
    const mission = await activeMission(h);
    const a = await addTask(h, mission, 'A');
    const b = await addTask(h, mission, 'B', [a.id]);
    expect((await h.store.getTask(b.id))?.status).toBe('pending');
    unwrap(await h.orch.tasks.markRunning(a.id));
    unwrap(await h.orch.tasks.markSucceeded(a.id, { value: 1 }));
    expect((await h.store.getTask(b.id))?.status).toBe('ready');
  });

  it('blocks a dependent after a permanent dependency failure', async () => {
    const h = harness();
    const mission = await activeMission(h);
    const a = await addTask(h, mission, 'A');
    const b = await addTask(h, mission, 'B', [a.id]);
    for (let i = 0; i < 3; i += 1) unwrap(await h.orch.tasks.markFailed(a.id, `failure ${i}`));
    expect((await h.store.getTask(a.id))?.status).toBe('failed');
    expect((await h.store.getTask(b.id))?.status).toBe('blocked');
  });

  it('re-arms a failure with a backoff window while attempts remain', async () => {
    const h = harness();
    const mission = await activeMission(h);
    const a = await addTask(h, mission, 'A');
    unwrap(await h.orch.tasks.markRunning(a.id));
    const failed = unwrap(await h.orch.tasks.markFailed(a.id, 'temporary'));
    expect(failed.retryScheduled).toBe(true);
    const fresh = await h.store.getTask(a.id);
    expect(fresh?.status).toBe('pending');
    expect(fresh?.attemptCount).toBe(1);
    expect(fresh?.scheduledFor).not.toBeNull();
  });

  it('rolls progress and completes a mission when every task terminates successfully', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const a = await addTask(h, missionId, 'Only task');
    unwrap(await h.orch.tasks.markRunning(a.id));
    const done = unwrap(await h.orch.tasks.markSucceeded(a.id));
    expect(done.missionProgress).toBe(100);
    expect((await h.store.getMission(missionId))?.status).toBe('completed');
  });

  it('computes a structural snapshot with depth and a topological order', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const a = await addTask(h, missionId, 'A');
    const b = await addTask(h, missionId, 'B', [a.id]);
    const c = await addTask(h, missionId, 'C', [b.id]);
    const snapshot = unwrap(await h.orch.tasks.graph(missionId));
    expect(snapshot.cycles).toEqual([]);
    expect(snapshot.depth).toBe(3);
    expect(snapshot.edges.length).toBe(2);
    expect(snapshot.order.indexOf(a.id)).toBeLessThan(snapshot.order.indexOf(c.id));
  });
});

// ---------------------------------------------------------------------------
// Authority / mandate
// ---------------------------------------------------------------------------

describe('mandates', () => {
  it('issues a mandate whose digest verifies and covers scoped capabilities', async () => {
    const h = harness();
    const mandate = unwrap(await h.orch.authority.issue({
      missionId: 'm1', subject: 'subject-1', scope: ['run', 'tool'], issuedBy: 'issuer',
    }));
    expect(unwrap(await h.orch.authority.verify(mandate.id)).valid).toBe(true);
    expect((await h.orch.authority.authorize('m1', 'run')).ok).toBe(true);
    const denied = await h.orch.authority.authorize('m1', 'delete');
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe('UNAUTHORIZED');
  });

  it('detects a tampered mandate by digest mismatch', async () => {
    const h = harness();
    const mandate = unwrap(await h.orch.authority.issue({
      missionId: 'm1', subject: 'subject-1', scope: ['run'], issuedBy: 'issuer',
    }));
    await h.store.saveMandate({ ...mandate, scope: ['*'] });
    const verification = unwrap(await h.orch.authority.verify(mandate.id));
    expect(verification.valid).toBe(false);
    expect(verification.reasons).toContain('digest_mismatch');
  });

  it('reports expired and revoked mandates and stops granting them', async () => {
    const h = harness();
    const expired = unwrap(await h.orch.authority.issue({
      missionId: 'm1', subject: 's', scope: ['run'], issuedBy: 'i', expiresAt: '2025-01-01T00:00:00.000Z',
    }));
    expect(unwrap(await h.orch.authority.verify(expired.id)).reasons).toContain('expired');
    expect((await h.orch.authority.authorize('m1', 'run')).ok).toBe(false);

    h.setNow('2026-02-01T00:00:00.000Z');
    const active = unwrap(await h.orch.authority.issue({
      missionId: 'm2', subject: 's', scope: ['run'], issuedBy: 'i',
    }));
    expect((await h.orch.authority.authorize('m2', 'run')).ok).toBe(true);
    unwrap(await h.orch.authority.revoke(active.id));
    expect(unwrap(await h.orch.authority.verify(active.id)).reasons).toContain('revoked');
    expect((await h.orch.authority.authorize('m2', 'run')).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Reflection
// ---------------------------------------------------------------------------

describe('reflection', () => {
  it('scores outcomes in a bounded, ordered way', () => {
    const success = scoreOutcome('completion', 1, ['a', 'b'], ['c']);
    const failure = scoreOutcome('setback', 0, [], []);
    expect(success.score).toBeGreaterThan(failure.score);
    expect(success.band).toBe('strong');
    expect(failure.band).toBe('poor');
    const clamped = scoreOutcome('progress', 99, [], []);
    expect(clamped.score).toBeLessThanOrEqual(100);
  });

  it('amends the mission context only for corrective outcomes', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const created = await h.orch.missions.update(missionId, { contextBrief: 'Original brief' });
    expect(created.ok).toBe(true);
    unwrap(await h.orch.reflection.write({
      missionId, outcome: 'course_correction', summary: 'Change course', adjustments: ['Prefer smaller steps'],
    }));
    expect((await h.store.getMission(missionId))?.contextBrief).toContain('Prefer smaller steps');
    const before = (await h.store.getMission(missionId))?.contextBrief;
    unwrap(await h.orch.reflection.write({
      missionId, outcome: 'progress', summary: 'Fine', adjustments: ['Ignored adjustment'],
    }));
    expect((await h.store.getMission(missionId))?.contextBrief).toBe(before);
  });

  it('records a finished run once and ignores duplicate events', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const input = { missionId, runId: 'run_1', status: 'failed', summary: 'First sentence. Second sentence. Third.' };
    expect(unwrap(await h.orch.reflection.onRunFinished(input)).wroteReflection).toBe(true);
    expect(unwrap(await h.orch.reflection.onRunFinished(input)).wroteReflection).toBe(false);
    const rows = unwrap(await h.orch.reflection.list(missionId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('setback');
    expect(rows[0]?.lessons.length).toBe(2);
  });

  it('distills with the completion layer and degrades without it', async () => {
    const withLlm = harness({ llm: fakeLlm });
    const missionId = await activeMission(withLlm);
    unwrap(await withLlm.orch.reflection.write({ missionId, outcome: 'progress', summary: 'A useful result.' }));
    expect(unwrap(await withLlm.orch.reflection.distill(missionId)).guidance).toContain('Five.');

    const withoutLlm = harness();
    const other = await activeMission(withoutLlm);
    unwrap(await withoutLlm.orch.reflection.write({ missionId: other, outcome: 'progress', summary: 'Recent result.' }));
    expect(unwrap(await withoutLlm.orch.reflection.distill(other)).guidance).toContain('Unrefined');
  });
});

// ---------------------------------------------------------------------------
// Handoff
// ---------------------------------------------------------------------------

describe('handoffs', () => {
  it('pauses a task, records the answer and resumes the task', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const task = await addTask(h, missionId, 'Needs a decision');
    const ticket = unwrap(await h.orch.handoffs.request({
      taskId: task.id, mode: 'think', question: 'Which path?', options: ['A', 'B'],
    }));
    expect(ticket.status).toBe('open');
    expect((await h.store.getTask(task.id))?.status).toBe('waiting_human');
    const resolved = unwrap(await h.orch.handoffs.resolve(ticket.id, 'Choose A'));
    expect(resolved.status).toBe('resolved');
    expect(resolved.answer).toBe('Choose A');
    expect((await h.store.getTask(task.id))?.payload['handoffAnswer']).toBe('Choose A');
    expect((await h.store.getTask(task.id))?.status).toBe('ready');
  });

  it('escalates an open ticket and expires old ones without changing the task', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const task = await addTask(h, missionId, 'Waiting task');
    const ticket = unwrap(await h.orch.handoffs.request({ taskId: task.id, mode: 'work', question: 'Proceed?' }));
    expect(unwrap(await h.orch.handoffs.escalate(ticket.id, 'too long')).urgency).toBe('urgent');
    h.setNow('2026-01-05T00:00:00.000Z');
    const expired = unwrap(await h.orch.handoffs.expireOld(72));
    expect(expired.some((t) => t.id === ticket.id)).toBe(true);
    expect((await h.store.getTask(task.id))?.status).toBe('waiting_human');
  });
});

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

describe('scheduler', () => {
  it('wakes a scheduled task when its window opens', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const scheduledFor = new Date(Date.parse(h.now()) + 60 * 60_000).toISOString();
    const task = unwrap(await h.orch.tasks.addTask({
      missionId, title: 'Later', kind: 'tool', scheduledFor,
    }));
    expect((await h.store.getTask(task.id))?.status).toBe('pending');
    h.setNow(new Date(Date.parse(scheduledFor) + 1000).toISOString());
    const scheduler = createScheduler({
      deps: h.deps, tasks: h.orch.tasks, handoffs: h.orch.handoffs, spawner: noSpawner,
    });
    const summary = unwrap(await scheduler.tick());
    expect(summary.woken).toBe(1);
    expect((await h.store.getTask(task.id))?.status).toBe('ready');
  });

  it('starts a ready work task through the injected spawner', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const task = await addTask(h, missionId, 'Do work');
    const scheduler = createScheduler({
      deps: h.deps,
      tasks: h.orch.tasks,
      handoffs: h.orch.handoffs,
      spawner: async () => ({ ok: true as const, value: { runId: 'run_9' } }),
    });
    const summary = unwrap(await scheduler.tick());
    expect(summary.scheduled).toBe(1);
    const fresh = await h.store.getTask(task.id);
    expect(fresh?.status).toBe('running');
    expect(fresh?.payload['runId']).toBe('run_9');
  });

  it('queues a review task for a drifting mission', async () => {
    const h = harness();
    const missionId = await activeMission(h, 'Drifting objective');
    await addTask(h, missionId, 'Existing work');
    h.setNow('2026-01-10T00:00:00.000Z');
    const scheduler = createScheduler({
      deps: h.deps, tasks: h.orch.tasks, handoffs: h.orch.handoffs, spawner: noSpawner,
    });
    const summary = unwrap(await scheduler.tick());
    expect(summary.drifted).toBeGreaterThanOrEqual(1);
    const tasks = unwrap(await h.orch.tasks.readyTasks(missionId));
    expect(tasks.some((t) => t.title === 'Course correction review for Drifting objective')).toBe(true);
  });

  it('resolves an all-terminal mission during a tick', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const task = await addTask(h, missionId, 'Finished outside the graph');
    await h.store.updateTask(task.id, { status: 'succeeded' });
    const scheduler = createScheduler({
      deps: h.deps, tasks: h.orch.tasks, handoffs: h.orch.handoffs, spawner: noSpawner,
    });
    const summary = unwrap(await scheduler.tick());
    expect(summary.completed).toBe(1);
    expect((await h.store.getMission(missionId))?.status).toBe('completed');
  });

  it('returns a zero summary for overlapping ticks', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    await addTask(h, missionId, 'Work');
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const scheduler = createScheduler({
      deps: h.deps,
      tasks: h.orch.tasks,
      handoffs: h.orch.handoffs,
      spawner: async () => { await gate; return { ok: true as const, value: { runId: 'r' } }; },
    });
    const first = scheduler.tick();
    const second = unwrap(await scheduler.tick());
    expect(second).toEqual({ scheduled: 0, woken: 0, drifted: 0, completed: 0 });
    (release as (() => void) | null)?.();
    unwrap(await first);
  });
});

// ---------------------------------------------------------------------------
// Mission lifecycle & reporting
// ---------------------------------------------------------------------------

describe('mission lifecycle', () => {
  it('ranks a ready work task above a ready tool task', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const tool = unwrap(await h.orch.tasks.addTask({ missionId, title: 'Tool step', kind: 'tool' }));
    const run = unwrap(await h.orch.tasks.addTask({ missionId, title: 'Work step', kind: 'run' }));
    const next = unwrap(await h.orch.missions.nextAction(missionId));
    expect(next?.taskId).toBe(run.id);
    expect(next?.taskId).not.toBe(tool.id);
  });

  it('cancels alive tasks on abort and archives only terminal missions', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const task = await addTask(h, missionId, 'Live task');
    unwrap(await h.orch.missions.abort(missionId, 'no longer needed'));
    expect((await h.store.getMission(missionId))?.status).toBe('aborted');
    expect((await h.store.getTask(task.id))?.status).toBe('cancelled');
    const archived = unwrap(await h.orch.missions.archive(missionId));
    expect(archived.status).toBe('archived');
  });

  it('derives blockers, overdue work and risk flags in a progress report', async () => {
    const h = harness();
    const missionId = await activeMission(h);
    const a = await addTask(h, missionId, 'Root');
    const b = await addTask(h, missionId, 'Dependent', [a.id]);
    await h.store.updateTask(a.id, { status: 'failed' });
    await h.store.updateTask(b.id, { status: 'blocked' });
    const report = unwrap(await h.orch.missions.progressReport(missionId));
    expect(report.taskCounts.blocked).toBe(1);
    expect(report.blockedTasks[0]?.taskId).toBe(b.id);
    expect(report.riskFlags).toContain('all_blocked');
  });
});

// ---------------------------------------------------------------------------
// Durable recovery (boot-time re-arm)
// ---------------------------------------------------------------------------

describe('durable recovery', () => {
  interface CapturedEvent {
    readonly name: string;
    readonly fields: Record<string, string | number>;
  }

  function recoveryHarness() {
    const h = harness();
    const events: CapturedEvent[] = [];
    const recovery = createRecovery({
      deps: h.deps,
      events: {
        record: (name, fields) => { events.push({ name, fields }); },
      },
    });
    return { ...h, events, recovery };
  }

  async function setStepStatus(h: ReturnType<typeof recoveryHarness>, id: string, status: 'running' | 'waiting_human' | 'succeeded') {
    await h.store.updateTask(id, {
      status,
      ...(status === 'running' ? { startedAt: '2026-01-01T00:00:00.000Z' } : {}),
      ...(status === 'succeeded' ? { finishedAt: '2026-01-01T00:00:00.000Z' } : {}),
    });
  }

  it('re-arms stale in-flight steps to pending and preserves settled steps', async () => {
    const h = recoveryHarness();
    const missionId = await activeMission(h);
    const running = await addTask(h, missionId, 'Running step');
    const waiting = await addTask(h, missionId, 'Waiting step');
    const done = await addTask(h, missionId, 'Done step');
    const queued = await addTask(h, missionId, 'Queued step');
    await setStepStatus(h, running.id, 'running');
    await setStepStatus(h, waiting.id, 'waiting_human');
    await setStepStatus(h, done.id, 'succeeded');
    const queuedBefore = (await h.store.getTask(queued.id))?.status;

    const recoveryAt = '2026-01-02T03:04:05.000Z';
    h.setNow(recoveryAt);
    const report = unwrap(await h.recovery.recoverStaleMissions());
    expect(report).toEqual({ resumed: 0, recovered: 1, held: 0, inspected: 1 });

    expect((await h.store.getTask(running.id))?.status).toBe('pending');
    expect((await h.store.getTask(running.id))?.startedAt).toBeNull();
    expect((await h.store.getTask(waiting.id))?.status).toBe('pending');
    expect((await h.store.getTask(done.id))?.status).toBe('succeeded');
    expect((await h.store.getTask(done.id))?.finishedAt).toBe('2026-01-01T00:00:00.000Z');
    // A step that was not in flight is left exactly as it was.
    expect((await h.store.getTask(queued.id))?.status).toBe(queuedBefore);

    const journaled = (await h.store.getMission(missionId)) as RecoverableMissionRecord | null;
    expect(journaled?.status).toBe('active');
    expect(journaled?.recoveryCount).toBe(1);
    expect(journaled?.lastRecoveredAt).toBe(recoveryAt);
  });

  it('emits mission.recovered and a sweep summary through the event sink', async () => {
    const h = recoveryHarness();
    const missionId = await activeMission(h);
    const step = await addTask(h, missionId, 'Live step');
    await setStepStatus(h, step.id, 'running');
    h.setNow('2026-01-03T00:00:00.000Z');

    unwrap(await h.recovery.recoverStaleMissions());

    const event = h.events.find(
      (e) => e.name === 'mission.recovered' && e.fields['action'] === 'recovered',
    );
    expect(event).toBeDefined();
    expect(event?.fields['missionId']).toBe(missionId);
    expect(event?.fields['fromStatus']).toBe('active');
    expect(event?.fields['recoveryCount']).toBe(1);
    expect(event?.fields['resetSteps']).toBe(1);
    expect(typeof event?.fields['note']).toBe('string');

    const sweep = h.events.find((e) => e.name === 'mission_recovery_complete');
    expect(sweep?.fields).toEqual({ resumed: 0, recovered: 1, held: 0, inspected: 1 });
  });

  it('holds paused missions unless the persisted resume policy permits auto-resume', async () => {
    const h = recoveryHarness();
    const missionId = await activeMission(h);
    unwrap(await h.orch.missions.pause(missionId));

    const held = unwrap(await h.recovery.recoverStaleMissions());
    expect(held.held).toBe(1);
    expect((await h.store.getMission(missionId))?.status).toBe('paused');
    expect(h.events.some((e) => e.name === 'mission.recovered' && e.fields['action'] === 'held')).toBe(true);

    const resumed = unwrap(await h.recovery.recoverStaleMissions({ resumePaused: true }));
    expect(resumed.resumed).toBe(1);
    expect((await h.store.getMission(missionId))?.status).toBe('active');
    expect(h.events.some((e) => e.name === 'mission.recovered' && e.fields['action'] === 'resumed')).toBe(true);
    // Resuming a held mission does not advance the recovery journal.
    const journaled = (await h.store.getMission(missionId)) as RecoverableMissionRecord | null;
    expect(journaled?.recoveryCount).toBeUndefined();
  });

  it('is idempotent: a second sweep does not re-journal or redo work', async () => {
    const h = recoveryHarness();
    const missionId = await activeMission(h);
    const step = await addTask(h, missionId, 'Live step');
    await setStepStatus(h, step.id, 'running');
    h.setNow('2026-01-02T00:00:00.000Z');

    const first = unwrap(await h.recovery.recoverStaleMissions());
    expect(first.recovered).toBe(1);

    h.setNow('2026-01-03T00:00:00.000Z');
    const beforeSecond = h.events.length;
    const second = unwrap(await h.recovery.recoverStaleMissions());
    expect(second).toEqual({ resumed: 1, recovered: 0, held: 0, inspected: 1 });

    const journaled = (await h.store.getMission(missionId)) as RecoverableMissionRecord | null;
    expect(journaled?.recoveryCount).toBe(1);
    expect(journaled?.lastRecoveredAt).toBe('2026-01-02T00:00:00.000Z');
    expect((await h.store.getTask(step.id))?.status).toBe('pending');
    const newRecoveries = h.events
      .slice(beforeSecond)
      .filter((e) => e.name === 'mission.recovered' && e.fields['action'] === 'recovered');
    expect(newRecoveries).toHaveLength(0);
  });

  it('reports resumed, recovered and held counts in one boot sweep', async () => {
    const h = recoveryHarness();

    const stale = await activeMission(h, 'Stale');
    const live = await addTask(h, stale, 'Live step');
    await setStepStatus(h, live.id, 'running');

    const clean = await activeMission(h, 'Clean');
    await addTask(h, clean, 'Queued step');

    const paused = await activeMission(h, 'Paused');
    unwrap(await h.orch.missions.pause(paused));

    const terminal = await activeMission(h, 'Terminal');
    await h.store.updateMission(terminal, { status: 'completed' });

    const draft = unwrap(await h.orch.missions.create({ title: 'Draft', objective: 'Not started' }));

    const report = unwrap(await h.recovery.recoverStaleMissions());
    expect(report).toEqual({ resumed: 1, recovered: 1, held: 1, inspected: 3 });

    expect((await h.store.getMission(terminal))?.status).toBe('completed');
    expect((await h.store.getMission(draft.id))?.status).toBe('draft');
  });
});
