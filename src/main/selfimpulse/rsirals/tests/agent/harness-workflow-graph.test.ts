/**
 * Workflow graph spec: DAG validation, execution plans in canonical stage
 * order, fail-closed node patching, and graph diffs (L4 patch bodies).
 */
import { describe, expect, it } from 'vitest';
import { defaultHarness } from '../../src/agent/harness/harness.js';
import {
  executionPlan,
  patchWorkflowNode,
  diffWorkflows,
  assertExecutableWorkflow,
  WorkflowGraphError,
} from '../../src/agent/harness/workflow-graph.js';

describe('workflow graph', () => {
  it('the default harness workflow plans cleanly in canonical order', () => {
    const harness = defaultHarness();
    const plan = executionPlan(harness.workflow);
    expect(plan.map((n) => n.kind)).toEqual(['perceive', 'retrieve', 'plan', 'act', 'observe', 'reflect']);
    expect(assertExecutableWorkflow(harness)).toHaveLength(plan.length);
  });

  it('rejects cycles and unknown dependencies', () => {
    const nodes = [
      { id: 'a', kind: 'perceive' as const, binding: '', dependsOn: ['b'] },
      { id: 'b', kind: 'retrieve' as const, binding: '', dependsOn: ['a'] },
    ];
    expect(() => executionPlan(nodes)).toThrow(WorkflowGraphError);
    expect(() => executionPlan([{ id: 'a', kind: 'perceive', binding: '', dependsOn: ['ghost'] }])).toThrow(/unknown node/);
    expect(() => executionPlan([
      { id: 'a', kind: 'perceive', binding: '', dependsOn: [] },
      { id: 'a', kind: 'retrieve', binding: '', dependsOn: [] },
    ])).toThrow(/duplicate node id/);
  });

  it('rejects plans whose stage order violates the canonical sequence', () => {
    // act depends on nothing while plan comes after — plan→act order broken.
    const nodes = [
      { id: 'p1', kind: 'perceive' as const, binding: '', dependsOn: [] },
      { id: 'r1', kind: 'act' as const, binding: '', dependsOn: [] },
      { id: 'a1', kind: 'plan' as const, binding: '', dependsOn: ['r1'] },
    ];
    expect(() => executionPlan(nodes)).toThrow(/stage order violated/);
  });

  it('patchWorkflowNode applies binding changes and rejects breaking ones', () => {
    const harness = defaultHarness();
    const patched = patchWorkflowNode(harness.workflow, 'act-4', { binding: 'mcp.tools.filtered' });
    expect(patched.find((n) => n.id === 'act-4')!.binding).toBe('mcp.tools.filtered');
    // A patch that re-parents a node onto itself would cycle → rejected.
    expect(() => patchWorkflowNode(harness.workflow, 'act-4', { dependsOn: ['act-4'] })).toThrow(WorkflowGraphError);
    expect(() => patchWorkflowNode(harness.workflow, 'ghost', { binding: 'x' })).toThrow(/unknown node/);
  });

  it('diffs workflows for the patch proposer', () => {
    const oldW = defaultHarness().workflow;
    const nextW = patchWorkflowNode(oldW, 'plan-3', { binding: 'l1.guidance-pack+v2' });
    const diff = diffWorkflows(oldW, nextW);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.bindingChanged).toEqual([{ id: 'plan-3', from: '', to: 'l1.guidance-pack+v2' }]);
    expect(diff.depsChanged).toHaveLength(0);
    expect(diffWorkflows(oldW, [...nextW, { id: 'gate-1', kind: 'gate', binding: 'safety.gate', dependsOn: ['reflect-6'] }]).added).toEqual(['gate-1']);
  });
});
