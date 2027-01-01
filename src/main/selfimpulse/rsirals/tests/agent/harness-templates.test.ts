/**
 * Stage template pack spec: validation, render-time slot checking, single-stage
 * patching and file round-trips (the L4 patchable surface).
 */
import { describe, expect, it } from 'vitest';
import {
  defaultTemplatePack,
  renderStage,
  validateTemplatePack,
  patchStage,
  stageTemplatesToFiles,
  filesToStageTemplates,
  inferSlots,
  TemplateRenderError,
} from '../../src/agent/harness/templates.js';

describe('stage template pack', () => {
  it('default pack covers all stages and renders each stage', () => {
    const pack = defaultTemplatePack();
    const rendered = renderStage(pack, 'observe', {
      toolName: 'text.transform',
      ok: true,
      observation: 'HELLO',
    });
    expect(rendered).toContain('text.transform');
    expect(rendered).toContain('HELLO');
    for (const kind of ['perceive', 'retrieve', 'plan', 'act', 'observe', 'reflect'] as const) {
      expect(pack.templates.some((t) => t.kind === kind)).toBe(true);
    }
  });

  it('rejects missing slots and slots outside the stage whitelist', () => {
    const pack = defaultTemplatePack();
    expect(() => renderStage(pack, 'observe', {})).toThrow(TemplateRenderError);
    // 'taskInput' is a perceive slot — not allowed for observe.
    expect(() => renderStage(pack, 'observe', { toolName: 't', ok: true, observation: 'x', taskInput: 'y' }))
      .toThrow(/not allowed/);
  });

  it('validateTemplatePack rejects packs missing a stage or with bad slots', () => {
    const pack = defaultTemplatePack();
    expect(() => validateTemplatePack(pack)).not.toThrow();
    const missing = { ...pack, templates: pack.templates.filter((t) => t.kind !== 'reflect') };
    expect(() => validateTemplatePack(missing)).toThrow(/every canonical stage/);
    expect(() => patchStage(pack, 'plan', { slots: ['taskInput'] })).toThrow(/not allowed/);
  });

  it('patchStage bumps the version and touches only the target stage', () => {
    const pack = defaultTemplatePack();
    const next = patchStage(pack, 'act', { template: 'Do exactly one tool call from: {tools}.' });
    expect(next.version).toBe(pack.version + 1);
    expect(next.templates.find((t) => t.kind === 'act')!.template).toContain('exactly one');
    expect(next.templates.find((t) => t.kind === 'perceive')).toEqual(pack.templates.find((t) => t.kind === 'perceive'));
    // The patch itself must still render.
    expect(renderStage(next, 'act', { tools: 'text.transform' })).toContain('text.transform');
  });

  it('round-trips through the file representation (L4 harness-tree shape)', () => {
    const pack = patchStage(defaultTemplatePack(), 'reflect', {
      template: 'Outcome was {outcome}. Next time: {lessons}',
    });
    const files = stageTemplatesToFiles(pack);
    expect(Object.keys(files)).toContain('templates/reflect.txt');
    const restored = filesToStageTemplates(files);
    expect(restored.version).toBe(pack.version);
    expect(restored.templates.find((t) => t.kind === 'reflect')!.template).toBe(
      pack.templates.find((t) => t.kind === 'reflect')!.template,
    );
  });

  it('infers slot names from a template body', () => {
    expect(inferSlots('Hello {taskInput} of type {taskType} — {guidance}')).toEqual(['taskInput', 'taskType', 'guidance']);
    expect(inferSlots('no slots here')).toEqual([]);
  });
});
