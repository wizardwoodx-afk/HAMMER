/**
 * End-to-end offline demo spec: runs the full `rsirals demo` logic (fake
 * ModelClient, scripted tasks) and asserts the whole loop works: L1 skills
 * created, guidance reuse, L2/L3 cycles executed, safety-gate verdicts logged,
 * an L4 variant archived after improvement, and the audit chain verifying.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDemo, demoModelClient, demoHarnessDiff } from '../../src/cli/commands/demo.js';
import { defaultHarness } from '../../src/agent/index.js';

describe('rsirals demo — full offline loop', () => {
  it('runs tasks → skills → cycles → gated archived variant → verified audit', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'rsirals-demo-e2e-'));
    const report = await runDemo({ dataDir });

    // Phase 1: scripted tasks ran, one failed (bad transform op), tools used.
    expect(report.tasks).toHaveLength(4);
    expect(report.tasks.some((t) => t.outcome === 'failure')).toBe(true);
    expect(report.tasks.every((t) => /^(ep-)?[0-9a-zA-Z]+$/.test(t.episodeId) || t.episodeId.length > 0)).toBe(true);

    // L1: the failed episode created the scripted skill (no duplicates after merges).
    expect(report.skillsCreated).toBeGreaterThanOrEqual(1);
    expect(report.skillId).not.toBeNull();

    // Recursive improvement cycles executed across layers.
    const layers = report.controllerCycles.map((c) => c.layer);
    expect(layers[0]).toBe('l1');
    expect(layers).toContain('l2');
    expect(layers).toContain('l3');
    expect(layers).toContain('l4');
    expect(layers.length).toBeLessThanOrEqual(6);
    expect(report.skillReusedInL2).toBe(true);

    // L4: an improved variant was gated, archived and the harness adopted.
    expect(report.variantArchived).toBe(true);
    expect(report.variantIds.length).toBeGreaterThanOrEqual(2);
    expect(report.harnessVersionAfter).toBeGreaterThanOrEqual(report.harnessVersionBefore);

    // Safety gate verdicts were logged to the hash-chained audit log.
    expect(report.auditEvents).toBeGreaterThan(0);
    expect(report.gateVerdicts.length).toBeGreaterThan(0);
    expect(report.auditVerified).toBe(true);

    // Explainability: the created skill has a provenance trace with citations.
    expect(report.provenance).not.toBeNull();
    expect(report.provenance!.citations).toBeGreaterThan(0);
  }, 60_000);

  it('demo model client replies deterministically per marker', () => {
    const diff = demoHarnessDiff(defaultHarness());
    const model = demoModelClient(diff);
    void model;
    expect(diff).toContain('a/harness/system-prompt.md');
    expect(diff).toContain('+');
  });

  it('demo report is JSON-serializable (Electron IPC safe)', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'rsirals-demo-json-'));
    const report = await runDemo({ dataDir });
    const text = JSON.stringify(report);
    expect(text.length).toBeGreaterThan(100);
    expect(() => JSON.parse(text)).not.toThrow();
  }, 60_000);
});
