/**
 * RolloutEngine verification: group sampling, temperature jitter, conditioning
 * injection, skill-usage extraction, timeout/salvage paths, budgets.
 */
import { describe, expect, it } from 'vitest';
import { RolloutEngine } from '../../src/l2/rollouts/rollout-engine.js';
import { extractSkillsUsed, applyConditioning, intersectConditionedSkills, buildSkillPromptSection } from '../../src/l2/rollouts/skill-conditioning.js';
import { TokenAccountant } from '../../src/l2/rollouts/token-accounting.js';
import { RolloutBudgetExceededError } from '../../src/l2/errors.js';
import type { RLContext, RolloutRequest, RolloutTask, RolloutTurn, SkillConditioning } from '../../src/l2/types.js';

const task: RolloutTask = { id: 't1', prompt: 'compute 2+2', domain: 'math', difficulty: 0.3, verifierId: 'v', metadata: {} };

function stubModel(behaviors?: Record<number, { content?: string; toolCall?: { id: string; name: string; argumentsJson: string } }>): RLContext['model'] {
  return {
    async complete(turns, opts) {
      const seedKey = opts.seed ?? 0;
      const b = behaviors?.[seedKey] ?? {};
      if (b.toolCall !== undefined) {
        return { content: '', toolCalls: [b.toolCall], promptTokens: 10, completionTokens: 4 };
      }
      return { content: b.content ?? 'The answer is 4.', promptTokens: 10, completionTokens: 5 };
    },
  };
}

function stubCtx(model: RLContext['model']): RLContext {
  return {
    model,
    skills: {
      retrieve: async () => [],
      getSkill: async () => undefined,
      recordUsage: async () => undefined,
    },
    events: { emit() {} } as unknown as RLContext['events'],
    rng: () => () => 0.5,
  };
}

function baseRequest(overrides?: Partial<RolloutRequest>): RolloutRequest {
  return {
    requestId: 'req1',
    groupSize: 3,
    tasks: [task],
    sampling: { temperature: 0.7, topP: 0.9, maxTokensPerTurn: 256, timeoutMs: 5000 },
    maxConcurrency: 3,
    ...overrides,
  };
}

describe('RolloutEngine group sampling', () => {
  it('executes G candidates per task and groups them', async () => {
    const engine = new RolloutEngine(stubCtx(stubModel()));
    const result = await engine.execute(baseRequest());
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].candidates).toHaveLength(3);
    expect(result.stats.trajectoriesCompleted).toBe(3);
    expect(result.aborted).toBe(false);
    expect(result.accounting.totalTokens).toBeGreaterThan(0);
  });

  it('candidates carry distinct seeds (0,1,2) for reproducibility', async () => {
    const seenSeeds: number[] = [];
    const model: RLContext['model'] = {
      async complete(_turns, opts) {
        seenSeeds.push(opts.seed ?? -1);
        return { content: 'x', promptTokens: 5, completionTokens: 5 };
      },
    };
    const engine = new RolloutEngine(stubCtx(model));
    await engine.execute(baseRequest({ sampling: { temperature: 0.7, topP: 0.9, maxTokensPerTurn: 64, timeoutMs: 1000, seed: 42 } }));
    expect(seenSeeds.sort((a, b) => a - b)).toEqual([42, 43, 44]);
  });

  it('runs a tool-call loop to completion', async () => {
    const executions: string[] = [];
    const engine = new RolloutEngine(stubCtx(stubModel({ 0: { toolCall: { id: 'c1', name: 'calc', argumentsJson: '{"op":"add"}' } } })), {
      maxTurns: 6,
      toolExecutor: {
        async execute(call) {
          executions.push(call.name);
          return { content: '4', isError: false };
        },
      },
    });
    const result = await engine.execute(baseRequest({ groupSize: 1 }));
    expect(executions).toEqual(['calc']);
    const traj = result.groups[0].candidates[0];
    expect(traj.status).toBe('completed');
    expect(traj.turns.some((t) => t.role === 'tool' && t.content === '4')).toBe(true);
  });

  it('marks trajectories salvaged when max turns is exhausted', async () => {
    const model: RLContext['model'] = {
      async complete() {
        return { content: 'thinking…', toolCalls: [{ id: 'c', name: 'loop', argumentsJson: '{}' }], promptTokens: 5, completionTokens: 5 };
      },
    };
    const engine = new RolloutEngine(stubCtx(model), { maxTurns: 3, toolExecutor: { async execute() { return { content: 'ok', isError: false }; } } });
    const result = await engine.execute(baseRequest({ groupSize: 1 }));
    expect(result.groups[0].candidates[0].status).toBe('salvaged');
  });

  it('captures model errors without failing the campaign', async () => {
    const model: RLContext['model'] = {
      async complete() {
        throw new Error('provider 500');
      },
    };
    const engine = new RolloutEngine(stubCtx(model));
    const result = await engine.execute(baseRequest({ groupSize: 2 }));
    expect(result.stats.trajectoriesFailed).toBe(2);
    expect(result.groups[0].candidates[0].status).toBe('model-error');
  });

  it('aborts cleanly when the token budget would be exceeded', async () => {
    const engine = new RolloutEngine(stubCtx(stubModel()));
    const result = await engine.execute(baseRequest({ groupSize: 2, budget: { maxTrajectories: 10, maxTokens: 10, maxWallClockMs: 60_000 } }));
    expect(result.aborted).toBe(true);
    expect(result.abortReason).toContain('token budget');
    expect(result.accounting.budgetRemaining).toBeLessThan(0);
  });

  it('caps the campaign at budget.maxTrajectories', async () => {
    const engine = new RolloutEngine(stubCtx(stubModel()));
    const result = await engine.execute(
      baseRequest({ groupSize: 5, budget: { maxTrajectories: 2, maxTokens: 1_000_000, maxWallClockMs: 60_000 } }),
    );
    expect(result.stats.trajectoriesRequested).toBe(2);
    expect(result.groups[0].candidates).toHaveLength(2);
  });

  it('reports skill usage back to the L1 port when conditioned', async () => {
    const recorded: [string, boolean][] = [];
    const ctx = stubCtx(stubModel({
      0: { toolCall: { id: 'c1', name: 'use_skill', argumentsJson: '{"skillId":"s9"}' } },
    }));
    ctx.skills.recordUsage = async (skillId, _t, success) => {
      recorded.push([skillId, success]);
    };
    const engine = new RolloutEngine(ctx);
    const conditioning: SkillConditioning = { skills: [{ id: 's9', name: 'adder' } as never], mode: 'system-prompt' };
    await engine.execute(baseRequest({ groupSize: 1, conditioning }));
    expect(recorded).toContainEqual(['s9', true]);
  });
});

describe('skill conditioning helpers', () => {
  it('patches the system prompt section', () => {
    const turns: RolloutTurn[] = [
      { role: 'system', content: 'base', tokenCount: 1 },
      { role: 'user', content: 'q', tokenCount: 1 },
    ];
    const out = applyConditioning(turns, { skills: [{ id: 's1', name: 'skill one', content: 'do X' } as never], mode: 'system-prompt' });
    expect(out[0].content).toContain('base');
    expect(out[0].content).toContain('skill one');
    expect(out).toHaveLength(2);
  });
  it('inserts fewshot prefix turns after system', () => {
    const out = applyConditioning(
      [{ role: 'system', content: 's', tokenCount: 1 }, { role: 'user', content: 'q', tokenCount: 1 }],
      { skills: [{ id: 's1', name: 'k' } as never], mode: 'fewshot-prefix' },
    );
    expect(out).toHaveLength(3);
    expect(out[1].role).toBe('user');
  });
  it('buildSkillPromptSection includes ids and bodies', () => {
    const section = buildSkillPromptSection([{ id: 'sid', name: 'Skill', content: 'body text' } as never]);
    expect(section).toContain('sid');
    expect(section).toContain('body text');
    expect(buildSkillPromptSection([])).toBe('');
  });
  it('extractSkillsUsed finds tool-based and argument-based reuse', () => {
    const used = extractSkillsUsed([
      { role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'use_skill', argumentsJson: '{"skillId":"abc-123"}' }], tokenCount: 1 },
      { role: 'assistant', content: 'per skill:xyz-9 done', tokenCount: 1 },
    ]);
    expect(used).toContain('abc-123');
    expect(used).toContain('xyz-9');
  });
  it('intersectConditionedSkills only keeps available ids', () => {
    const cond: SkillConditioning = { skills: [{ id: 'a' } as never, { id: 'b' } as never], mode: 'system-prompt' };
    expect(intersectConditionedSkills(cond, ['a', 'ghost'])).toEqual(['a']);
    expect(intersectConditionedSkills(undefined, ['a'])).toEqual([]);
  });
});

describe('TokenAccountant', () => {
  it('accumulates and snapshots', () => {
    const acc = new TokenAccountant({ maxTrajectories: 5, maxTokens: 100, maxWallClockMs: 1000 });
    acc.record(10, 20);
    acc.record(30, 0);
    const snap = acc.snapshot();
    expect(snap.promptTokens).toBe(40);
    expect(snap.completionTokens).toBe(20);
    expect(snap.budgetRemaining).toBe(40);
  });
  it('throws RolloutBudgetExceededError on overspend and latches abort', () => {
    const acc = new TokenAccountant({ maxTrajectories: 5, maxTokens: 10, maxWallClockMs: 1000 });
    expect(() => acc.record(20, 20)).toThrow(RolloutBudgetExceededError);
    expect(acc.aborted).toBe(true);
    acc.record(1, 1); // no further throw once latched
    expect(acc.snapshot().totalTokens).toBe(42);
  });
  it('wouldExceedTokenBudget is a non-throwing probe', () => {
    const acc = new TokenAccountant({ maxTrajectories: 5, maxTokens: 100, maxWallClockMs: 1000 });
    expect(acc.wouldExceedTokenBudget(50)).toBe(false);
    expect(acc.wouldExceedTokenBudget(500)).toBe(true);
  });
});
