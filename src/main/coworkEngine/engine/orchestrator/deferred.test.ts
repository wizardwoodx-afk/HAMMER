import { describe, expect, it } from 'vitest';
import {
  createInMemoryStepEffectsStore,
  createReplayEffectsLookup,
  createStepEffectsJournal,
} from '../persistence/stepEffects';
import { unwrap } from '../shared/result';
import { createDeferredStartQueue } from './deferred';
import { createRecovery } from './recovery';
import type {
  DigestPort,
  MissionRecord,
  MissionTaskRecord,
  OrchestratorDeps,
  OrchestratorStore,
  ReflectionRecord,
  HandoffTicketRecord,
  MandateRecord,
} from './types';

function mission(id: string, createdAt: string, status: MissionRecord['status'] = 'active'): MissionRecord {
  return {
    id,
    title: id,
    objective: 'objective',
    status,
    horizonDays: 30,
    priority: 'normal',
    successCriteria: 'done',
    contextBrief: 'brief',
    progress: 0,
    parentMissionId: null,
    startedAt: null,
    targetDate: null,
    completedAt: null,
    createdAt,
    updatedAt: createdAt,
  };
}

function task(id: string, missionId: string, status: MissionTaskRecord['status']): MissionTaskRecord {
  return {
    id,
    missionId,
    title: id,
    description: 'step',
    status,
    kind: 'run',
    dependsOn: [],
    payload: {},
    result: {},
    attemptCount: 0,
    maxAttempts: 3,
    scheduledFor: null,
    startedAt: status === 'running' ? '2026-01-01T00:00:00.000Z' : null,
    finishedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

class Store implements OrchestratorStore {
  readonly missions = new Map<string, MissionRecord>();
  readonly tasks = new Map<string, MissionTaskRecord>();

  async createMission(record: MissionRecord): Promise<MissionRecord> {
    this.missions.set(record.id, { ...record });
    return record;
  }
  async getMission(id: string): Promise<MissionRecord | null> {
    return this.missions.get(id) ?? null;
  }
  async listMissions(): Promise<MissionRecord[]> {
    return [...this.missions.values()].map((m) => ({ ...m }));
  }
  async updateMission(id: string, patch: Partial<MissionRecord>): Promise<MissionRecord> {
    const next = { ...this.missions.get(id)!, ...patch };
    this.missions.set(id, next);
    return next;
  }
  async createTask(record: MissionTaskRecord): Promise<MissionTaskRecord> {
    this.tasks.set(record.id, record);
    return record;
  }
  async getTask(id: string): Promise<MissionTaskRecord | null> {
    return this.tasks.get(id) ?? null;
  }
  async listTasks(missionId: string): Promise<MissionTaskRecord[]> {
    return [...this.tasks.values()].filter((t) => t.missionId === missionId).map((t) => ({ ...t }));
  }
  async updateTask(id: string, patch: Partial<MissionTaskRecord>): Promise<MissionTaskRecord> {
    const next = { ...this.tasks.get(id)!, ...patch };
    this.tasks.set(id, next);
    return next;
  }
  async createReflection(record: ReflectionRecord): Promise<ReflectionRecord> { return record; }
  async listReflections(): Promise<ReflectionRecord[]> { return []; }
  async getMandate(): Promise<MandateRecord | null> { return null; }
  async listMandates(): Promise<MandateRecord[]> { return []; }
  async saveMandate(record: MandateRecord): Promise<MandateRecord> { return record; }
  async getTicket(): Promise<HandoffTicketRecord | null> { return null; }
  async listTickets(): Promise<HandoffTicketRecord[]> { return []; }
  async saveTicket(record: HandoffTicketRecord): Promise<HandoffTicketRecord> { return record; }
}

const digest: DigestPort = {
  hash: (text) => text,
  equals: (a, b) => a === b,
};

function harness(startMission?: (id: string) => void | Promise<void>) {
  const store = new Store();
  const deps: OrchestratorDeps = {
    store,
    clock: () => '2026-02-01T00:00:00.000Z',
    newId: (prefix) => `${prefix}1`,
    digest,
  };
  const recovery = createRecovery({ deps, ...(startMission ? { startMission } : {}) });
  return { store, recovery };
}

describe('deferred start queue', () => {
  it('preserves park order and ignores duplicate ids', () => {
    const queue = createDeferredStartQueue();
    queue.park('m2');
    queue.park('m1');
    queue.park('m2');
    expect(queue.size).toBe(2);
    expect(queue.snapshot()).toEqual(['m2', 'm1']);
  });

  it('releases in order and is idempotent', async () => {
    const queue = createDeferredStartQueue();
    queue.park('a');
    queue.park('b');
    queue.park('c');
    const seen: string[] = [];
    expect(await queue.flush(async (id) => { seen.push(id); })).toBe(3);
    expect(seen).toEqual(['a', 'b', 'c']);
    expect(queue.size).toBe(0);
    expect(await queue.flush(() => { throw new Error('must not run'); })).toBe(0);
  });
});

describe('recovery startup barrier', () => {
  it('parks recovered and resumed missions in sweep order, then releases them once', async () => {
    const started: string[] = [];
    const { store, recovery } = harness((id) => { started.push(id); });
    const stale = mission('m-stale', '2026-01-01T00:00:00.000Z');
    const clean = mission('m-clean', '2026-01-02T00:00:00.000Z');
    const paused = mission('m-paused', '2026-01-03T00:00:00.000Z', 'paused');
    await store.createMission(stale);
    await store.createMission(clean);
    await store.createMission(paused);
    await store.createTask(task('t1', stale.id, 'running'));

    const report = unwrap(await recovery.recoverStaleMissions({ deferStart: true }));
    expect(report).toEqual({ resumed: 1, recovered: 1, held: 1, inspected: 3 });
    expect(started).toEqual([]);
    expect(recovery.deferredCount()).toBe(2);

    await recovery.recoverStaleMissions({ resumePaused: true, deferStart: true });
    expect(recovery.deferredCount()).toBe(3);

    expect(unwrap(await recovery.flushDeferredStarts())).toBe(3);
    expect(started).toEqual([stale.id, clean.id, paused.id]);
    expect(unwrap(await recovery.flushDeferredStarts())).toBe(0);
    expect(started).toHaveLength(3);
  });

  it('leaves behavior unchanged when deferStart is false', async () => {
    const started: string[] = [];
    const { store, recovery } = harness((id) => { started.push(id); });
    await store.createMission(mission('m1', '2026-01-01T00:00:00.000Z'));
    await store.createMission(mission('m2', '2026-01-02T00:00:00.000Z'));

    const first = await recovery.recoverStaleMissions();
    expect(unwrap(first).resumed).toBe(2);
    expect(started).toEqual(['m1', 'm2']);
    expect(recovery.deferredCount()).toBe(0);
    expect(unwrap(await recovery.flushDeferredStarts())).toBe(0);
    expect(started).toEqual(['m1', 'm2']);
  });

  it('consults recorded effects through the replay lookup without touching sweep state', async () => {
    const journal = createStepEffectsJournal({
      store: createInMemoryStepEffectsStore(),
      digest: { sha256: (text) => text },
      clock: () => '2026-01-01T00:00:00.000Z',
    });
    await journal.record(
      { missionId: 'm1', stepId: 's1', tool: 'message.send', args: { body: 'hello' } },
      { ok: true, summary: 'sent' }
    );

    const store = new Store();
    await store.createMission(mission('m1', '2026-01-01T00:00:00.000Z'));
    const recovery = createRecovery({
      deps: {
        store,
        clock: () => '2026-02-01T00:00:00.000Z',
        newId: (prefix) => `${prefix}1`,
        digest,
      },
      stepEffects: createReplayEffectsLookup(journal),
    });

    const effects = unwrap(await recovery.recordedEffectsFor('m1'));
    expect(effects.map((effect) => effect.summary)).toEqual(['sent']);
    expect(recovery.deferredCount()).toBe(0);
  });

  it('skips a mission that turned terminal while parked', async () => {
    const started: string[] = [];
    const { store, recovery } = harness((id) => { started.push(id); });
    const live = mission('m-live', '2026-01-01T00:00:00.000Z');
    const doomed = mission('m-doomed', '2026-01-02T00:00:00.000Z');
    await store.createMission(live);
    await store.createMission(doomed);
    await recovery.recoverStaleMissions({ deferStart: true });
    await store.updateMission(doomed.id, { status: 'completed' });

    expect(unwrap(await recovery.flushDeferredStarts())).toBe(2);
    expect(started).toEqual([live.id]);
  });
});
