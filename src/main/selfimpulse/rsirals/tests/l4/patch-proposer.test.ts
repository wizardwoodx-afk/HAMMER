/**
 * PatchProposer spec: prompt construction, diff extraction from model
 * output, validation pipeline, structured failure reasons for scope
 * violations and malformed output (DGM self-edit protocol).
 */
import { describe, expect, it } from 'vitest';
import { PatchProposer, extractDiff } from '../../src/l4/patching/patch-proposer.js';
import { MemSourceStore, goodDiff, safetyDiff, proposalResponse } from './helpers.js';

const LIMITS = {
  maxFilesTouched: 10,
  maxDiffBytes: 100_000,
  maxAddedLines: 100,
  maxRemovedLines: 100,
  extraForbiddenPrefixes: [],
  riskWeights: { code: 0.6, prompt: 0.2, 'tool-config': 0.4, workflow: 0.35, nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2 },
};

function proposer(responses: string[]): PatchProposer {
  return new PatchProposer(
    {
      id: 'fake',
      model: 'fake',
      complete: async () => ({
        text: responses.shift() ?? '',
        toolUses: [],
        stopReason: 'end-turn' as const,
        usage: { inputTokens: 50, outputTokens: 80, cacheReadTokens: 0 },
        model: 'fake',
        latencyMs: 1,
      }),
      countTokens: async (t) => t.length,
    },
    LIMITS,
  );
}

describe('extractDiff', () => {
  it('extracts the last fenced diff block and the rationale line', () => {
    const out = extractDiff('```diff\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n+x\n```\nRATIONALE: because tests\n');
    expect(out.diff).toContain('+x');
    expect(out.rationale).toBe('because tests');
  });

  it('returns null when no diff block exists', () => {
    expect(extractDiff('no diff here').diff).toBeNull();
  });
});

describe('PatchProposer', () => {
  const base = async () => MemSourceStore.fromTree({ 'src/agent/system-prompt.ts': 'export const SYSTEM_PROMPT = "You are RSIRALS.";\n' });

  it('returns a validated proposal for a good model response', async () => {
    const p = proposer([proposalResponse(goodDiff(), 'clarity')]);
    const result = await p.propose({ baseVariantId: 'root', sources: await base() });
    expect(result.proposal).not.toBeNull();
    expect(result.proposal!.kind).toBe('prompt');
    expect(result.proposal!.files).toContain('src/agent/system-prompt.ts');
    expect(result.proposal!.rationale).toBe('clarity');
    expect(result.proposal!.checks.some((c) => c.name === 'scope-guard' && c.passed)).toBe(true);
    expect(result.tokensUsed).toBe(130);
  });

  it('reports a structured failure for safety-dir proposals (never throws)', async () => {
    const p = proposer([proposalResponse(safetyDiff())]);
    const result = await p.propose({ baseVariantId: 'root', sources: await base() });
    expect(result.proposal).toBeNull();
    expect(result.failureReason).toBe('scope-violation');
    expect(result.failureDetail).toContain('forbidden');
  });

  it('reports no-diff-found when the model output has no fenced diff', async () => {
    const p = proposer(['I thought about it but have no patch.']);
    const result = await p.propose({ baseVariantId: 'root', sources: await base() });
    expect(result.proposal).toBeNull();
    expect(result.failureReason).toBe('no-diff-found');
  });

  it('reports validation-failed for diffs that do not apply', async () => {
    const mismatched = [
      '```diff',
      '--- a/src/agent/system-prompt.ts',
      '+++ b/src/agent/system-prompt.ts',
      '@@ -1,1 +1,2 @@',
      ' context that does not exist in the file',
      '+patch',
      '```',
      'RATIONALE: n/a',
      '',
    ].join('\n');
    const p = proposer([mismatched]);
    const result = await p.propose({ baseVariantId: 'root', sources: await base() });
    expect(result.proposal).toBeNull();
    expect(result.failureReason).toBe('validation-failed');
  });

  it('records the full prompt including feedback + failed-patch history', async () => {
    const prompts: Array<Array<{ role: string; content: string }>> = [];
    const client = {
      id: 'fake',
      model: 'fake',
      complete: async (messages: Array<{ role: string; content: string }>) => {
        prompts.push(messages);
        return {
          text: proposalResponse(goodDiff()),
          toolUses: [],
          stopReason: 'end-turn' as const,
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
          model: 'fake',
          latencyMs: 1,
        };
      },
      countTokens: async (t: string) => t.length,
    };
    const p = new PatchProposer(client, LIMITS);
    await p.propose({
      baseVariantId: 'root-variant',
      sources: await base(),
      options: {
        feedback: {
          suiteScores: [{ benchmarkId: 'suite-a', score: 0.4, passRate: 0.4 }],
          weaknesses: ['suite-a: weak on math family'],
          previousFailedPatchIds: ['patch-abc'],
        },
      },
    });
    const userMsg = prompts[0]!.find((m) => m.role === 'user')!.content;
    expect(userMsg).toContain('Base variant: root-variant');
    expect(userMsg).toContain('suite-a: score=0.400');
    expect(userMsg).toContain('weak on math family');
    expect(userMsg).toContain('patch-abc');
    expect(userMsg).toContain('src/agent/system-prompt.ts');
  });
});
