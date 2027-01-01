// Shared L3 test fixtures: scripted fake ModelClient, trajectory/episode
// builders, in-memory ports, and a simple event collector.

import type {
  ModelClient, CompletionRequest, CompletionResponse, SkillLibrary, LibrarySkill, SkillCandidateInput,
  RolloutEngine, RolloutOptions, Verifier, VerifyResult,
} from '../../src/l3/ports.js';
import type { Task, Trajectory, TrajectoryStep, Outcome } from '../../src/l3/base.js';
import { TypedEventBus } from '../../src/l3/eventbus.js';

export { describe, it, expect } from 'vitest';

/** Scripted fake model: each complete() call pops the next scripted reply. */
export class FakeModelClient implements ModelClient {
  readonly modelId = 'fake-model-1';
  readonly calls: CompletionRequest[] = [];
  private queue: string[] = [];
  private fallback!: string | ((req: CompletionRequest) => string);

  constructor(script?: string[] | ((req: CompletionRequest) => string), private readonly fallbackText = 'Final synthesized answer: the result is correct.') {
    this.fallback = this.fallbackText;
    if (Array.isArray(script)) this.queue = [...script];
    else if (script) this.fallback = script;
  }

  enqueue(text: string): void {
    this.queue.push(text);
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    this.calls.push(request);
    let text: string;
    const next = this.queue.shift();
    if (next !== undefined) text = next;
    else if (typeof this.fallback === 'function') text = this.fallback(request);
    else text = this.fallback;
    return {
      text,
      usage: { inputTokens: 50, outputTokens: Math.ceil(text.length / 4) },
    };
  }
}

export function makeStep(i: number, overrides: Partial<TrajectoryStep> = {}): TrajectoryStep {
  return {
    index: i,
    role: 'executor',
    action: `do-step-${i}`,
    thought: `reasoning about step ${i} in detail`,
    observation: `observation ${i}`,
    tokensIn: 100,
    tokensOut: 50,
    ...overrides,
  };
}

export function makeOutcome(overrides: Partial<Outcome> = {}): Outcome {
  return { success: true, score: 0.9, verifierPass: true, qualityScore: 0.85, ...overrides };
}

export function makeTrajectory(overrides: {
  id?: string; taskId?: string; steps?: TrajectoryStep[]; outcome?: Outcome;
  tokensSpent?: number; createdAt?: number; metadata?: Record<string, string | number | boolean>;
} = {}): Trajectory {
  const steps = overrides.steps ?? [makeStep(0), makeStep(1), makeStep(2)];
  return {
    id: overrides.id ?? `trj_${Math.random().toString(36).slice(2, 8)}`,
    taskId: overrides.taskId ?? 'task_1',
    steps,
    outcome: overrides.outcome ?? makeOutcome(),
    tokensSpent: overrides.tokensSpent ?? steps.length * 150,
    createdAt: overrides.createdAt ?? Date.now(),
    metadata: overrides.metadata,
  };
}

export function makeTask(overrides: Partial<Task> = {}): Task {
  return { id: 'task_1', description: 'Compute the sum of the first ten prime numbers', ...overrides };
}

/** In-memory SkillLibrary fake that records upserts. */
export class FakeSkillLibrary implements SkillLibrary {
  readonly skills = new Map<string, LibrarySkill>();
  private counter = 0;

  async list(): Promise<readonly LibrarySkill[]> {
    return [...this.skills.values()];
  }

  async get(id: string): Promise<LibrarySkill | undefined> {
    return this.skills.get(id);
  }

  async upsert(input: SkillCandidateInput): Promise<LibrarySkill> {
    const id = `skl_${++this.counter}`;
    const skill: LibrarySkill = { id, name: input.name, instruction: input.instruction, domain: input.domain, evidence: input.evidence };
    this.skills.set(id, skill);
    return skill;
  }
}

/** Fake rollout engine returning scripted trajectories per batch. */
export class FakeRolloutEngine implements RolloutEngine {
  readonly batches: Array<{ tasks: readonly Task[]; options: RolloutOptions }> = [];
  constructor(private readonly factory: (tasks: readonly Task[], options: RolloutOptions) => Trajectory[]) {}

  async runBatch(tasks: readonly Task[], options: RolloutOptions): Promise<readonly Trajectory[]> {
    this.batches.push({ tasks, options });
    return this.factory(tasks, options);
  }
}

/** Scripted verifier. */
export class FakeVerifier implements Verifier {
  constructor(private readonly fn: (task: Task, trajectory: Trajectory) => VerifyResult) {}
  async verify(task: Task, trajectory: Trajectory): Promise<VerifyResult> {
    return this.fn(task, trajectory);
  }
}

export function makeBus(): TypedEventBus {
  return new TypedEventBus();
}

/** Build N winning + M failing trajectories on shared tasks (for curation tests). */
export function makeWinnersAndLosers(taskIds: string[], winnersPerTask = 2, losersPerTask = 1): Trajectory[] {
  const out: Trajectory[] = [];
  for (const taskId of taskIds) {
    for (let w = 0; w < winnersPerTask; w++) {
      out.push(makeTrajectory({
        taskId,
        id: `win_${taskId}_${w}`,
        steps: [makeStep(0), makeStep(1, { action: 'verify-result' }), makeStep(2)],
        outcome: makeOutcome({ score: 0.9, qualityScore: 0.85 }),
      }));
    }
    for (let l = 0; l < losersPerTask; l++) {
      out.push(makeTrajectory({
        taskId,
        id: `lose_${taskId}_${l}`,
        steps: [makeStep(0, { thought: '' })],
        outcome: makeOutcome({ success: false, score: 0.2, verifierPass: false, qualityScore: 0.2 }),
      }));
    }
  }
  return out;
}
