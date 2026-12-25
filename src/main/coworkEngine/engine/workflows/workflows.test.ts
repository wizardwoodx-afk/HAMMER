/**
 * Behavioral tests for the workflow module: graph validation, cycle rules,
 * execution order, fork/join, template instantiation, park/resume semantics,
 * replay and the injected ports.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  WORKFLOW_GRAPH_EXAMPLE,
  WORKFLOW_TEMPLATES,
  createInMemoryWorkflowStore,
  executor,
  graphDepth,
  ok,
  reachableSteps,
  resetWorkflowPorts,
  revisitableSteps,
  setToolExecutor,
  setWorkflowLlm,
  setWorkflowStore,
  stepsFlowingInto,
  validateGraph,
  validateGraphDetailed,
  validateWorkflowInput,
  workflows,
  type WorkflowLlm,
} from './index';

const fakeLlm: WorkflowLlm = {
  async complete() {
    return ok({
      content: 'model answer',
      model: 'fake-model',
      usage: { tokensIn: 10, tokensOut: 5 },
    });
  },
  async completeJson() {
    return ok({
      content: '{"ok":true}',
      parsed: { ok: true },
      usage: { tokensIn: 10, tokensOut: 5, model: 'fake-model' },
    });
  },
};

beforeEach(() => {
  resetWorkflowPorts();
  setWorkflowStore(createInMemoryWorkflowStore());
  setWorkflowLlm(fakeLlm);
  setToolExecutor(async (tool) => ok({ output: `executed ${tool}` }));
});

function defineLinear(slug = 'linear'): Promise<boolean> {
  return workflows
    .define({
      slug,
      name: 'Linear flow',
      graph: {
        entry: 'a',
        steps: {
          a: {
            id: 'a',
            kind: 'transform',
            name: 'A',
            next: ['b'],
            params: { expression: 'template', template: 'A-{{context.tag}}' },
          },
          b: {
            id: 'b',
            kind: 'transform',
            name: 'B',
            next: ['c'],
            params: { expression: 'template', template: 'B-{{steps.a.result}}' },
          },
          c: {
            id: 'c',
            kind: 'transform',
            name: 'C',
            params: { expression: 'template', template: 'C-{{steps.b.result}}' },
          },
        },
      },
      inputSchema: {
        type: 'object',
        required: ['tag'],
        properties: { tag: { type: 'string' } },
      },
    })
    .then((result) => result.ok);
}

function defineHuman(slug = 'human'): Promise<boolean> {
  return workflows
    .define({
      slug,
      name: 'Approval flow',
      graph: {
        entry: 'prepare',
        steps: {
          prepare: {
            id: 'prepare',
            kind: 'transform',
            name: 'Prepare',
            next: ['gate'],
            params: { expression: 'template', template: 'ready' },
          },
          gate: {
            id: 'gate',
            kind: 'human_approval',
            name: 'Gate',
            next: ['finish'],
            params: { question: 'Proceed?', options: ['approve', 'reject'] },
          },
          finish: {
            id: 'finish',
            kind: 'transform',
            name: 'Finish',
            params: { expression: 'template', template: 'done' },
          },
        },
      },
    })
    .then((result) => result.ok);
}

describe('graph validation', () => {
  it('accepts a well-formed graph and reports its normalized shape', () => {
    const result = validateGraph({
      entry: 'only',
      steps: {
        only: { id: 'only', kind: 'transform', name: 'Only', params: {} },
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.entry).toBe('only');
      expect(result.value.steps.only?.name).toBe('Only');
    }
  });

  it('rejects a missing entry and an unknown edge target', () => {
    const missingEntry = validateGraph({
      entry: 'nope',
      steps: { a: { id: 'a', kind: 'transform', name: 'A', params: {} } },
    });
    expect(missingEntry.ok).toBe(false);
    if (!missingEntry.ok) expect(missingEntry.error.code).toBe('INVALID_INPUT');

    const dangling = validateGraph({
      entry: 'a',
      steps: {
        a: { id: 'a', kind: 'transform', name: 'A', next: ['ghost'], params: {} },
      },
    });
    expect(dangling.ok).toBe(false);
    if (!dangling.ok) expect(dangling.error.message).toContain('unknown step');
  });

  it('rejects duplicate edges and a record key that disagrees with its step id', () => {
    const duplicate = validateGraph({
      entry: 'a',
      steps: {
        a: { id: 'a', kind: 'transform', name: 'A', next: ['b', 'b'], params: {} },
        b: { id: 'b', kind: 'transform', name: 'B', params: {} },
      },
    });
    expect(duplicate.ok).toBe(false);

    const mismatch = validateGraph({
      entry: 'a',
      steps: {
        a: { id: 'b', kind: 'transform', name: 'A', params: {} },
      },
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.message).toContain('must equal');
  });

  it('enforces fork fan-out and join arity', () => {
    const fork = validateGraph({
      entry: 'f',
      steps: {
        f: { id: 'f', kind: 'parallel_fork', name: 'F', next: ['b'], params: {} },
        b: { id: 'b', kind: 'transform', name: 'B', params: {} },
      },
    });
    expect(fork.ok).toBe(false);
    if (!fork.ok) expect(fork.error.message).toContain('at least 2 branches');

    const join = validateGraph({
      entry: 'j',
      steps: {
        j: { id: 'j', kind: 'join', name: 'J', joinCount: 2, params: {} },
      },
    });
    expect(join.ok).toBe(false);
    if (!join.ok) expect(join.error.message).toContain('joinCount');
  });

  it('detects a pure compute cycle and allows a parking cycle as a warning', () => {
    const pureCycle = validateGraph({
      entry: 'a',
      steps: {
        a: { id: 'a', kind: 'transform', name: 'A', next: ['b'], params: {} },
        b: { id: 'b', kind: 'transform', name: 'B', next: ['a'], params: {} },
      },
    });
    expect(pureCycle.ok).toBe(false);
    if (!pureCycle.ok) {
      expect(pureCycle.error.code).toBe('LOOP_DETECTED');
      expect(pureCycle.error.message).toContain('no parking step');
    }

    const parkingCycle = validateGraphDetailed({
      entry: 'a',
      steps: {
        a: { id: 'a', kind: 'signal', name: 'A', next: ['b'], params: { signal: 'go' } },
        b: { id: 'b', kind: 'transform', name: 'B', next: ['a'], params: {} },
      },
    });
    expect(parkingCycle.ok).toBe(true);
    if (parkingCycle.ok) {
      expect(parkingCycle.value.warnings.some((w) => w.includes('parks at'))).toBe(true);
    }
  });

  it('exposes reachability, fan-in, depth and revisitable analytics', () => {
    const validated = validateGraph({
      entry: 'a',
      steps: {
        a: { id: 'a', kind: 'signal', name: 'A', next: ['b'], params: { signal: 'go' } },
        b: { id: 'b', kind: 'transform', name: 'B', next: ['a'], params: {} },
        orphan: { id: 'orphan', kind: 'transform', name: 'Orphan', params: {} },
      },
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const graph = validated.value;
    expect(reachableSteps(graph)).toEqual(expect.arrayContaining(['a', 'b']));
    expect(reachableSteps(graph)).not.toContain('orphan');
    expect(stepsFlowingInto(graph, 'a')).toEqual(['b']);
    expect(graphDepth(graph)).toBe(1);
    expect(revisitableSteps(graph).has('a')).toBe(true);
    expect(revisitableSteps(graph).has('b')).toBe(true);
  });

  it('validates start inputs against a schema-lite contract', () => {
    const schema = {
      type: 'object',
      required: ['count'],
      properties: { count: { type: 'integer' }, label: { type: 'string' } },
    };
    const missing = validateWorkflowInput(schema, {});
    expect(missing.ok).toBe(false);
    const wrongType = validateWorkflowInput(schema, { count: 'two' });
    expect(wrongType.ok).toBe(false);
    const accepted = validateWorkflowInput(schema, { count: 2, extra: true });
    expect(accepted.ok).toBe(true);
  });
});

describe('execution order and cursor movement', () => {
  it('runs payable steps in order and propagates placeholder outputs', async () => {
    expect(await defineLinear()).toBe(true);
    const started = await workflows.start({ slug: 'linear', input: { tag: 'x' } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    expect(started.value.status).toBe('succeeded');
    expect(started.value.steps.map((step) => step.stepId)).toEqual(['a', 'b', 'c']);
    const outputs = started.value.output.steps as Record<string, { result: string }>;
    expect(outputs.a.result).toBe('A-x');
    expect(outputs.b.result).toBe('B-A-x');
    expect(outputs.c.result).toBe('C-B-A-x');
  });

  it('fans out on a fork and folds branch cursors back at a join', async () => {
    const defined = await workflows.define({
      slug: 'branching',
      name: 'Branching flow',
      graph: {
        entry: 'fork',
        steps: {
          fork: {
            id: 'fork',
            kind: 'parallel_fork',
            name: 'Fork',
            next: ['left', 'right', 'extra'],
            params: {},
          },
          left: {
            id: 'left',
            kind: 'transform',
            name: 'Left',
            next: ['join'],
            params: { expression: 'template', template: 'L' },
          },
          right: {
            id: 'right',
            kind: 'transform',
            name: 'Right',
            next: ['join'],
            params: { expression: 'template', template: 'R' },
          },
          extra: {
            id: 'extra',
            kind: 'transform',
            name: 'Extra',
            next: ['join'],
            params: { expression: 'template', template: 'E' },
          },
          join: { id: 'join', kind: 'join', name: 'Join', joinCount: 3, next: ['end'], params: {} },
          end: {
            id: 'end',
            kind: 'transform',
            name: 'End',
            params: { expression: 'template', template: 'done' },
          },
        },
      },
    });
    expect(defined.ok).toBe(true);

    const started = await workflows.start({ slug: 'branching', input: {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.status).toBe('succeeded');
    const ids = started.value.steps.map((step) => step.stepId);
    expect(ids).toEqual(expect.arrayContaining(['fork', 'left', 'right', 'extra', 'join', 'end']));
    const joinRow = started.value.steps.find((step) => step.stepId === 'join');
    expect(joinRow).toBeDefined();
    expect((joinRow?.output.arrived as string[]).length).toBe(3);
  });

  it('routes llm_call and tool_call steps through the injected ports', async () => {
    const defined = await workflows.define({
      slug: 'ports',
      name: 'Ports flow',
      graph: {
        entry: 'think',
        steps: {
          think: {
            id: 'think',
            kind: 'llm_call',
            name: 'Think',
            next: ['act'],
            params: { prompt: 'Decide', format: 'json', schemaHint: 'Return an object.' },
          },
          act: {
            id: 'act',
            kind: 'tool_call',
            name: 'Act',
            next: ['gate'],
            params: { tool: 'artifact.update', args: { title: 'x' } },
          },
          gate: {
            id: 'gate',
            kind: 'human_approval',
            name: 'Gate',
            params: { question: 'Proceed?' },
          },
        },
      },
    });
    expect(defined.ok).toBe(true);

    const started = await workflows.start({ slug: 'ports', input: {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.status).toBe('waiting_human');
    const think = started.value.steps.find((step) => step.stepId === 'think');
    const act = started.value.steps.find((step) => step.stepId === 'act');
    expect((think?.output.parsed as { ok: boolean })?.ok).toBe(true);
    expect(act?.output.output).toBe('executed artifact.update');
  });
});

describe('park and resume semantics', () => {
  it('does not advance a human gate on a plain resume, but continues on approval', async () => {
    expect(await defineHuman()).toBe(true);
    const started = await workflows.start({ slug: 'human', input: {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.status).toBe('waiting_human');
    expect(started.value.waitingAt).toBe('gate');

    const nudged = await workflows.resume(started.value.id);
    expect(nudged.ok).toBe(true);
    if (nudged.ok) expect(nudged.value.status).toBe('waiting_human');
    const midRun = await workflows.getRun(started.value.id);
    expect(midRun.ok ? midRun.value.status : undefined).toBe('waiting_human');

    const resolved = await workflows.humanResolution(started.value.id, true, 'ship it');
    expect(resolved.ok).toBe(true);
    if (resolved.ok) expect(resolved.value.status).toBe('succeeded');
    const after = await workflows.getRun(started.value.id);
    expect(after.ok && after.value.status === 'succeeded').toBe(true);
  });

  it('fails the run on rejection and refuses to resume a terminal run', async () => {
    expect(await defineHuman('reject')).toBe(true);
    const started = await workflows.start({ slug: 'reject', input: {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const rejected = await workflows.humanResolution(started.value.id, false, 'not now');
    expect(rejected.ok).toBe(true);
    if (rejected.ok) expect(rejected.value.status).toBe('failed');
    const after = await workflows.getRun(started.value.id);
    expect(after.ok && after.value.errorText === 'human rejected: not now').toBe(true);

    const resumed = await workflows.resume(started.value.id);
    expect(resumed.ok).toBe(false);
    if (!resumed.ok) expect(resumed.error.code).toBe('WORKFLOW_INVALID_TRANSITION');
  });

  it('parks on a named signal, rejects a stale signal and resumes on a match', async () => {
    const defined = await workflows.define({
      slug: 'signalled',
      name: 'Signal flow',
      graph: {
        entry: 'wait',
        steps: {
          wait: {
            id: 'wait',
            kind: 'signal',
            name: 'Wait',
            next: ['finish'],
            params: { signal: 'go' },
          },
          finish: {
            id: 'finish',
            kind: 'transform',
            name: 'Finish',
            params: { expression: 'template', template: 'done' },
          },
        },
      },
    });
    expect(defined.ok).toBe(true);

    const started = await workflows.start({ slug: 'signalled', input: {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.waitingAt).toBe('wait');

    const wrong = await workflows.fireSignal(started.value.id, 'stop');
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error.code).toBe('INVALID_INPUT');

    const right = await workflows.fireSignal(started.value.id, 'go');
    expect(right.ok).toBe(true);
    if (right.ok) expect(right.value.status).toBe('succeeded');
  });

  it('fires a due timer from the scheduler tick and finishes the run', async () => {
    const defined = await workflows.define({
      slug: 'timed',
      name: 'Timer flow',
      graph: {
        entry: 'wait',
        steps: {
          wait: {
            id: 'wait',
            kind: 'timer',
            name: 'Wait',
            next: ['finish'],
            params: { until: Date.now() - 1_000 },
          },
          finish: {
            id: 'finish',
            kind: 'transform',
            name: 'Finish',
            params: { expression: 'template', template: 'done' },
          },
        },
      },
    });
    expect(defined.ok).toBe(true);

    const started = await workflows.start({ slug: 'timed', input: {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.status).toBe('waiting_timer');

    const tick = await workflows.tick();
    expect(tick.ok).toBe(true);
    if (tick.ok) {
      expect(tick.value.timersChecked).toBe(1);
      expect(tick.value.timersFired).toBe(1);
    }
    const after = await workflows.getRun(started.value.id);
    expect(after.ok && after.value.status === 'succeeded').toBe(true);
  });

  it('claims a correlation key only among live runs', async () => {
    expect(await defineHuman('correlated')).toBe(true);
    const first = await workflows.start({ slug: 'correlated', input: {}, correlationKey: 'order-1' });
    expect(first.ok).toBe(true);
    const second = await workflows.start({ slug: 'correlated', input: {}, correlationKey: 'order-1' });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe('WORKFLOW_CORRELATION_CONFLICT');

    if (first.ok) {
      await workflows.humanResolution(first.value.id, true);
      const third = await workflows.start({ slug: 'correlated', input: {}, correlationKey: 'order-1' });
      expect(third.ok).toBe(true);
    }
  });
});

describe('templates, replay and bindings', () => {
  it('instantiates a prebuilt template as a validated definition', async () => {
    expect(WORKFLOW_TEMPLATES.length).toBe(5);
    for (const template of WORKFLOW_TEMPLATES) {
      expect(validateGraph(template.graph).ok).toBe(true);
    }
    const onboarding = WORKFLOW_TEMPLATES.find((t) => t.slug === 'onboarding-flow');
    expect(onboarding?.graph).toBe(WORKFLOW_GRAPH_EXAMPLE);

    const template = WORKFLOW_TEMPLATES.find((t) => t.slug === 'weekly-digest');
    expect(template).toBeDefined();
    if (template === undefined) return;
    const defined = await workflows.define({
      slug: template.slug,
      name: template.name,
      description: template.description,
      graph: template.graph,
      inputSchema: { ...template.inputSchema },
    });
    expect(defined.ok).toBe(true);

    const stored = await workflows.getDef(template.slug);
    expect(stored.ok).toBe(true);
    if (stored.ok) {
      expect(stored.value.graph.entry).toBe(template.graph.entry);
      expect(Object.keys(stored.value.graph.steps).length).toBe(
        Object.keys(template.graph.steps).length,
      );
    }
    expect(validateWorkflowInput(template.inputSchema, {}).ok).toBe(false);
  });

  it('rebuilds a chronological decision log for a finished run', async () => {
    expect(await defineLinear('replayed')).toBe(true);
    const started = await workflows.start({ slug: 'replayed', input: { tag: 'z' } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const replay = await workflows.replay(started.value.id);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.value.runId).toBe(started.value.id);
    expect(replay.value.finalStatus).toBe('succeeded');
    for (let i = 1; i < replay.value.entries.length; i += 1) {
      expect(replay.value.entries[i]?.at).toBeGreaterThanOrEqual(replay.value.entries[i - 1]?.at ?? 0);
    }
    const decisions = replay.value.entries.map((entry) => entry.decision);
    expect(decisions).toContain('step_started');
    expect(decisions).toContain('step_succeeded');
    expect(decisions).toContain('run_started');
  });

  it('fails loudly when the persistence port is not bound', async () => {
    resetWorkflowPorts();
    const defined = await workflows.define({
      slug: 'unbound',
      name: 'Unbound',
      graph: { entry: 'only', steps: { only: { id: 'only', kind: 'transform', name: 'Only', params: {} } } },
    });
    expect(defined.ok).toBe(false);
    if (!defined.ok) {
      expect(defined.error.code).toBe('INTERNAL');
      expect(defined.error.message).toContain('not bound');
    }
  });

  it('exposes the executor surface for direct use', () => {
    expect(typeof executor.processRun).toBe('function');
    expect(typeof executor.resolveHuman).toBe('function');
    expect(typeof executor.fireSignal).toBe('function');
    expect(typeof executor.fireDueTimer).toBe('function');
  });
});
