/**
 * Behavioral tests for the agent module: tool contracts, budget guards,
 * context assembly and postcondition verification.
 */

import { describe, expect, it } from 'vitest';
import {
  assembleContext,
  createBudgetEnforcer,
  frequencyDigest,
  isSameUtcDay,
  mapRole,
  matchGlossary,
  pcFailed,
  pcPassed,
  rollupSummary,
  scorePath,
  searchQueryFrom,
  tierLabel,
  tokenize,
  toolCatalogSummary,
  toolTier,
  verifyRollup,
  verifyToolStep,
  warningCrossing,
  type AssemblyConstraint,
  type AssemblyFile,
  type AssemblyGlossary,
  type AssemblyMessage,
  type AssemblySource,
  type AssemblyWorkspace,
  type BudgetWarningEvent,
  type SnapshotRef,
  type StepUpdate,
  type VerifiedStepRow,
  type WorkspaceBudget,
} from './index';

const CLOCK = Date.UTC(2026, 0, 15, 12, 0, 0);

const step: VerifiedStepRow = { id: 's1', runId: 'r1', toolName: 'fs.write', status: 'succeeded', title: 'write' };

function makeWorkspaceBudget(overrides: Partial<WorkspaceBudget> = {}): WorkspaceBudget {
  return {
    workspaceId: 'w1',
    dailySpentMicros: 0,
    dailyUsdMicrosCap: 1_000_000_000,
    dailyWindowStartMs: CLOCK,
    pausedUntilMs: null,
    lastWarningRatio: 0,
    loopSignatureThreshold: 5,
    ...overrides,
  };
}

function makeSource(overrides: Partial<AssemblySource> = {}): AssemblySource {
  const workspace: AssemblyWorkspace = {
    name: 'project',
    slug: 'project',
    accessMode: 'read_write_snapshot',
    enforcementMode: 'hard_validator',
  };
  return {
    workspace: async () => workspace,
    nodeCount: async () => 3,
    constraints: async () => [],
    glossary: async () => [],
    spentMicros: async () => 0,
    messages: async () => [],
    searchFiles: async () => [],
    listFiles: async () => [],
    ...overrides,
  };
}

function constraint(id: string, ruleText: string, overrides: Partial<AssemblyConstraint> = {}): AssemblyConstraint {
  return {
    id,
    workspaceId: null,
    ruleText,
    rationale: '',
    enforcementMode: 'hard_validator',
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function glossaryEntry(canonicalName: string, synonyms: readonly string[]): AssemblyGlossary {
  return {
    canonicalName,
    synonyms,
    definitionSqlOrLogic: `definition of ${canonicalName}`,
    authoritativeSource: 'spec',
    ownerTeam: 'data',
    unit: '',
    isVerified: true,
  };
}

function fileNode(path: string): AssemblyFile {
  return { path, isDirectory: false, semanticCategory: 'code' };
}

function message(role: AssemblyMessage['role'], content: string, index: number): AssemblyMessage {
  return { role, content, createdAt: `2026-01-01T00:00:${String(index).padStart(2, '0')}Z` };
}

describe('tool contracts and text helpers', () => {
  it('tokenizes text by dropping stopwords, duplicates and short fragments', () => {
    expect(tokenize('Please find the report and the REPORT')).toEqual(['report']);
    expect(tokenize('a an I of')).toEqual([]);
  });

  it('builds a compact search query and falls back to raw text', () => {
    expect(searchQueryFrom('Find the invoice report for March')).toBe('invoice report march');
    expect(searchQueryFrom('!!!')).toBe('!!!');
    expect(searchQueryFrom('one two three four five six seven eight nine', 10)).toHaveLength(10);
  });

  it('reports tool tiers and renders a deterministic catalog', () => {
    expect(toolTier('fs.delete')).toBe(3);
    expect(tierLabel(0)).toBe('T0');
    expect(toolCatalogSummary()).toContain('- fs.read (T0, read-only): Read file content from a mounted workspace.');
  });

  it('builds passing and failing postcondition verdicts', () => {
    expect(pcPassed('exists', 'file present')).toEqual({ check: 'exists', passed: true, evidence: 'file present' });
    expect(pcFailed('exists', 'file missing').passed).toBe(false);
  });

  it('maps stored roles onto provider roles', () => {
    expect(mapRole('tool')).toEqual({ role: 'assistant', prefix: '[tool output] ' });
    expect(mapRole('steer')).toEqual({ role: 'user', prefix: '[steer] ' });
    expect(mapRole('unknown')).toEqual({ role: 'user', prefix: '' });
  });

  it('scores paths and caps compact digests', () => {
    expect(scorePath('/src/invoice-parser.ts', ['invoice', 'parse'])).toBeGreaterThan(0);
    expect(scorePath('/README.md', ['invoice'])).toBe(0);
    const digest = frequencyDigest([{ role: 'user', content: 'alpha beta beta' }]);
    expect(digest).toContain('beta(1)');
    expect(digest.length).toBeLessThanOrEqual(400);
  });
});

describe('budget enforcer', () => {
  it('allows a healthy run and halts at the run ceiling', async () => {
    const enforcer = createBudgetEnforcer({ now: () => CLOCK });
    const healthy = await enforcer.preFlightCheck({ id: 'r1', workspaceId: null, costUsdMicros: 10, budgetUsdMicros: 100 });
    expect(healthy.ok && healthy.value.verdict).toBe('allow');
    const spent = await enforcer.preFlightCheck({ id: 'r2', workspaceId: null, costUsdMicros: 100, budgetUsdMicros: 100 });
    expect(spent.ok && spent.value.verdict).toBe('halt');
  });

  it('halts on a workspace daily cap and on a paused window', async () => {
    const enforcer = createBudgetEnforcer({ now: () => CLOCK });
    enforcer.setWorkspaceBudget(makeWorkspaceBudget({ dailySpentMicros: 1_000, dailyUsdMicrosCap: 1_000 }));
    const capped = await enforcer.preFlightCheck({ id: 'r3', workspaceId: 'w1', costUsdMicros: 1, budgetUsdMicros: 100 });
    expect(capped.ok && capped.value.verdict).toBe('halt');

    enforcer.setWorkspaceBudget(makeWorkspaceBudget({ workspaceId: 'w2', pausedUntilMs: CLOCK + 60_000 }));
    const paused = await enforcer.preFlightCheck({ id: 'r4', workspaceId: 'w2', costUsdMicros: 1, budgetUsdMicros: 100 });
    expect(paused.ok && paused.value.verdict).toBe('halt');
  });

  it('warns at a high run ratio and resets a workspace on the next UTC day', async () => {
    let now = CLOCK;
    const enforcer = createBudgetEnforcer({ now: () => now });
    const warned = await enforcer.preFlightCheck({ id: 'r5', workspaceId: 'w1', costUsdMicros: 85, budgetUsdMicros: 100 });
    expect(warned.ok && warned.value.verdict).toBe('warn');
    expect(warned.ok && warned.value.ratio).toBeCloseTo(0.85);

    const started = Date.UTC(2026, 0, 15, 1, 0, 0);
    enforcer.setWorkspaceBudget(
      makeWorkspaceBudget({ dailySpentMicros: 50, dailyUsdMicrosCap: 100, dailyWindowStartMs: started, lastWarningRatio: 0.5 }),
    );
    now = Date.UTC(2026, 0, 16, 1, 0, 0);
    expect(isSameUtcDay(started, now)).toBe(false);
    const fresh = await enforcer.preFlightCheck({ id: 'r6', workspaceId: 'w1', costUsdMicros: 1, budgetUsdMicros: 100 });
    expect(fresh.ok && fresh.value.verdict).toBe('allow');
    expect(enforcer.workspaceBudget('w1')?.dailySpentMicros).toBe(0);
    expect(enforcer.workspaceBudget('w1')?.lastWarningRatio).toBe(0);
  });

  it('meters cost as the single writer, clamps negatives and rejects unknown runs', async () => {
    const costs: number[] = [];
    const enforcer = createBudgetEnforcer({ now: () => CLOCK, onCost: (event) => costs.push(event.costUsdMicros) });
    enforcer.registerRun({ id: 'm1', workspaceId: 'w1', costUsdMicros: 0, budgetUsdMicros: 1_000 });
    const first = await enforcer.meterStep('m1', 250);
    expect(first.ok && first.value.runCostMicros).toBe(250);
    expect(first.ok && first.value.dailySpentMicros).toBe(250);
    const clamped = await enforcer.meterStep('m1', -50);
    expect(clamped.ok && clamped.value.runCostMicros).toBe(250);
    expect(costs).toEqual([250, 250]);
    const missing = await enforcer.meterStep('unknown', 1);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
  });

  it('emits each warning threshold only once per scope', async () => {
    const warnings: BudgetWarningEvent[] = [];
    const enforcer = createBudgetEnforcer({ now: () => CLOCK, onWarning: (event) => warnings.push(event) });
    enforcer.registerRun({ id: 'run', workspaceId: 'w1', costUsdMicros: 0, budgetUsdMicros: 1_000 });
    for (const cost of [500, 300, 150, 50]) await enforcer.meterStep('run', cost);
    const runWarnings = warnings.filter((event) => event.scope === 'run');
    expect(runWarnings.map((event) => event.ratio)).toEqual([0.5, 0.8, 0.95]);
    expect(warnings.some((event) => event.scope === 'workspace')).toBe(false);
    expect(warningCrossing(1, 0.95)).toBe(0);
  });

  it('trips the loop detector at the threshold, resets the signature and honors a workspace override', async () => {
    const loops: string[] = [];
    const enforcer = createBudgetEnforcer({ now: () => CLOCK, onLoop: (event) => loops.push(event.toolName) });
    enforcer.registerRun({ id: 'lr', workspaceId: null, costUsdMicros: 0, budgetUsdMicros: 100 });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const result = await enforcer.recordToolSignature('lr', 'fs.read', 'abc');
      expect(result.ok && result.value.loopDetected).toBe(false);
    }
    const fifth = await enforcer.recordToolSignature('lr', 'fs.read', 'abc');
    expect(fifth.ok && fifth.value.loopDetected).toBe(true);
    expect(fifth.ok && fifth.value.threshold).toBe(5);
    expect(loops).toEqual(['fs.read']);
    expect(enforcer.signatureCount('lr', 'fs.read', 'abc')).toBe(0);

    enforcer.setWorkspaceBudget(makeWorkspaceBudget({ loopSignatureThreshold: 3 }));
    enforcer.registerRun({ id: 'lr2', workspaceId: 'w1', costUsdMicros: 0, budgetUsdMicros: 100 });
    for (let attempt = 0; attempt < 2; attempt += 1) await enforcer.recordToolSignature('lr2', 'fs.write', 'xyz');
    const third = await enforcer.recordToolSignature('lr2', 'fs.write', 'xyz');
    expect(third.ok && third.value.threshold).toBe(3);
    expect(third.ok && third.value.loopDetected).toBe(true);
  });

  it('clears per-run warning and signature state without dropping cost', async () => {
    const warnings: BudgetWarningEvent[] = [];
    const enforcer = createBudgetEnforcer({ now: () => CLOCK, onWarning: (event) => warnings.push(event) });
    enforcer.registerRun({ id: 'clear', workspaceId: null, costUsdMicros: 0, budgetUsdMicros: 100 });
    await enforcer.meterStep('clear', 60);
    await enforcer.recordToolSignature('clear', 'fs.read', 'hash');
    expect(warnings).toHaveLength(1);
    enforcer.clearRunBudgetState('clear');
    expect(enforcer.signatureCount('clear', 'fs.read', 'hash')).toBe(0);
    expect(enforcer.runCost('clear')).toBe(60);
    await enforcer.meterStep('clear', 30);
    expect(warnings).toHaveLength(2);
  });
});

describe('context assembler', () => {
  it('assembles the protected block with constraints, glossary, scope and budget', async () => {
    const source = makeSource({
      constraints: async () => [
        constraint('c1', 'Always quote identifiers', { rationale: 'clarity' }),
        constraint('c2', 'Use UTC everywhere', { workspaceId: 'w1' }),
      ],
      glossary: async () => [glossaryEntry('invoice', ['bill'])],
      nodeCount: async () => 7,
      spentMicros: async () => 250_000,
    });
    const result = await assembleContext(
      { runId: 'r1', workspaceId: 'w1', goal: 'Reconcile the invoice', budgetUsdMicros: 1_000_000 },
      source,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.constraintCount).toBe(2);
    expect(result.value.glossaryCount).toBe(1);
    expect(result.value.system).toContain('<protected>');
    expect(result.value.system).toContain('Always quote identifiers');
    expect(result.value.system).toContain('SEMANTIC GLOSSARY');
    expect(result.value.system).toContain('7 nodes in scope');
    expect(result.value.system).toContain('$0.25 of the $1.00');
  });

  it('keeps the most recent messages verbatim and digests the older ones', async () => {
    const all = Array.from({ length: 26 }, (_, index) =>
      index < 2 ? message('user', 'alpha beta beta', index) : message('user', `recent ${index}`, index),
    );
    all[3] = message('tool', 'tool payload', 3);
    all[4] = message('interrupt', 'stop briefly', 4);
    const result = await assembleContext(
      { runId: 'r1', workspaceId: 'w1', goal: 'Summarize', budgetUsdMicros: 1_000 },
      makeSource({ messages: async () => all }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.messages).toHaveLength(24);
    expect(result.value.messages[0]?.content).toBe('recent 2');
    expect(result.value.messages[1]).toEqual({ role: 'assistant', content: '[tool output] tool payload' });
    expect(result.value.messages[2]?.role).toBe('user');
    expect(result.value.digest).toContain('Earlier exchange (2 messages');
    expect(result.value.digest).toContain('beta(2)');
  });

  it('ranks relevant files by goal overlap and falls back to listing', async () => {
    const source = makeSource({
      searchFiles: async () => [fileNode('/src/invoice-parser.ts'), fileNode('/README.md')],
      listFiles: async () => [fileNode('/docs/invoice.md'), fileNode('/notes.txt')],
    });
    const result = await assembleContext(
      { runId: 'r1', workspaceId: 'w1', goal: 'parse invoice', budgetUsdMicros: 1_000 },
      source,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.relevantFiles.length).toBeGreaterThan(1);
    expect(result.value.relevantFiles[0]?.path).toContain('invoice-parser');
    expect(result.value.system).toContain('RELEVANT FILES');
  });

  it('matches glossary terms by canonical name and synonym overlap', () => {
    const matched = matchGlossary(
      [glossaryEntry('receipt', []), glossaryEntry('invoice', ['bill'])],
      tokenize('invoice bill'),
    );
    expect(matched[0]?.canonicalName).toBe('invoice');
    expect(matched).toHaveLength(1);
  });

  it('reports an INTERNAL error when a source callback throws', async () => {
    const source = makeSource({
      messages: async () => {
        throw new Error('store down');
      },
    });
    const result = await assembleContext(
      { runId: 'r1', workspaceId: 'w1', goal: 'anything', budgetUsdMicros: 1_000 },
      source,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('INTERNAL');
      expect(result.error.retryable).toBe(true);
    }
  });
});

describe('postcondition verifier', () => {
  it('accepts a contract-free execution without writing anything', async () => {
    let writes = 0;
    const verdict = await verifyToolStep(step, { output: 'x', postcondition: null }, { onStepUpdate: () => { writes += 1; } });
    expect(verdict.passed).toBe(true);
    expect(verdict.postconditionJson).toBeNull();
    expect(writes).toBe(0);
  });

  it('persists a passing verdict without changing the step status', async () => {
    const updates: StepUpdate[] = [];
    const verdict = await verifyToolStep(
      step,
      { output: 'x', postcondition: pcPassed('exists', 'ok') },
      { onStepUpdate: (update) => updates.push(update) },
    );
    expect(verdict.passed).toBe(true);
    // SAFETY: the verdict always serializes a plain JSON object.
    const payload = JSON.parse(verdict.postconditionJson ?? '{}') as Record<string, unknown>;
    expect(payload).toEqual({ check: 'exists', passed: true, evidence: 'ok', recovery: [] });
    expect(updates[0]?.status).toBeNull();
  });

  it('marks a failed check as verification_failed with snapshot recovery', async () => {
    const updates: StepUpdate[] = [];
    const snapshots: SnapshotRef[] = [
      { id: 'snap-1', reason: 'before edit' },
      { id: 'snap-0', reason: 'older' },
    ];
    const verdict = await verifyToolStep(
      step,
      { output: '', postcondition: pcFailed('exists', 'missing') },
      { snapshots, onStepUpdate: (update) => updates.push(update) },
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.recovery).toContain('Roll back via snapshot snap-1 (before edit) through restoreSnapshot.');
    expect(updates[0]?.status).toBe('verification_failed');
  });

  it('surfaces a step-update persistence failure instead of swallowing it', async () => {
    const verdict = await verifyToolStep(
      step,
      { output: '', postcondition: pcFailed('exists', 'missing') },
      { onStepUpdate: () => { throw new Error('write rejected'); } },
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.persistenceError).toContain('write rejected');
  });

  it('aggregates step statuses and formats the rollup summary', () => {
    const rollup = verifyRollup([
      { status: 'succeeded' },
      { status: 'verification_failed' },
      { status: 'skipped' },
      { status: 'running' },
      { status: 'rolled_back' },
    ]);
    expect(rollup).toMatchObject({
      total: 5,
      succeeded: 1,
      verificationFailed: 1,
      skipped: 2,
      pending: 1,
      overallPassed: false,
    });
    expect(rollupSummary(rollup)).toContain('1 verification-failed');
    expect(verifyRollup([{ status: 'succeeded' }]).overallPassed).toBe(true);
  });
});
