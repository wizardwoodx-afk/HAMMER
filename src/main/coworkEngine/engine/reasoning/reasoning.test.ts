import { afterEach, describe, expect, it, vi } from 'vitest';
import { setReasoningCompletion, type ReasoningCompletionInput, type ReasoningCompletionResult } from './llm';
import { ok, type Result } from './types';
import { cot } from './chainOfThought';
import { tot } from './tot';
import { sc } from './self-consistency';
import { criticRefine } from './critic-refine';
import { hypothesisSearch } from './hypothesis';
import { promptMessages, scVariant, SCHEMA_HINTS, PROMPT_COST_MODEL } from './prompts';

type Reply = Result<ReasoningCompletionResult>;

const reply = (content: string, tokensIn = 10, tokensOut = 5): Reply =>
  ok({ content, tokensIn, tokensOut });

function systemOf(input: ReasoningCompletionInput): string {
  return input.messages.find((message) => message.role === 'system')?.content ?? '';
}

function textOf(input: ReasoningCompletionInput): string {
  return input.messages.map((message) => message.content).join('\n');
}

const cotStepReply = (action: 'continue' | 'conclude', conclusion?: string): Reply =>
  reply(
    JSON.stringify(
      action === 'conclude'
        ? { thought: 'final step', action, conclusion }
        : { thought: 'intermediate step', action },
    ),
  );

afterEach(() => {
  setReasoningCompletion(null);
});

describe('chain of thought', () => {
  it('advances one step per call and concludes with the expected confidence', async () => {
    const seen: number[] = [];
    setReasoningCompletion(async (input) => {
      const text = textOf(input);
      const step = /STEP TO PRODUCE: (\d+)/.exec(text);
      if (step) seen.push(Number(step[1]));
      if (text.includes('STEP TO PRODUCE: 1')) return cotStepReply('continue');
      return cotStepReply('conclude', 'The answer is Paris.');
    });

    const result = await cot.solve({ question: 'Capitals?' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('The answer is Paris.');
    expect(result.value.confidence).toBe(0.82);
    expect(result.value.trace).toHaveLength(2);
    expect(result.value.tokensUsed).toBe(30);
    expect(seen).toEqual([1, 2]);
  });

  it('preserves the partial chain when the step ceiling is hit without a conclusion', async () => {
    setReasoningCompletion(async () => cotStepReply('continue'));
    const result = await cot.solve({ question: 'Endless?', maxSteps: 2 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('REASONING_BUDGET_EXHAUSTED');
    expect(result.error.details?.['stepsCompleted']).toBe(2);
    expect(String(result.error.details?.['partialSteps'])).toContain('intermediate step');
  });

  it('rejects an empty question before any completion call', async () => {
    const complete = vi.fn(async (): Promise<Reply> => reply('{}'));
    setReasoningCompletion(complete);
    const result = await cot.solve({ question: '   ' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT');
    expect(complete).not.toHaveBeenCalled();
  });
});

describe('tree of thought', () => {
  it('prunes the beam to the configured width and records pruned nodes', async () => {
    let scoreCall = 0;
    setReasoningCompletion(async (input) => {
      const system = systemOf(input);
      if (system.includes('tree-of-thought explorer')) {
        return reply(
          JSON.stringify([
            { thought: 'a', tentativeConclusion: 'Answer A' },
            { thought: 'b', tentativeConclusion: 'Answer B' },
            { thought: 'c', tentativeConclusion: 'Answer C' },
          ]),
        );
      }
      if (system.includes('scoring stage of a tree-of-thought')) {
        scoreCall += 1;
        const scores = scoreCall === 1 ? [5, 3, 1] : [7, 2, 0];
        return reply(JSON.stringify(scores.map((score, index) => ({ index, score, rationale: 'ok' }))));
      }
      return reply(JSON.stringify({ conclusion: 'Synthesized' }));
    });

    const result = await tot.solve({ question: 'Prune?', beamWidth: 1, branchFactor: 3, maxDepth: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(scoreCall).toBe(2);
    const summary = result.value.trace.find((record) => record['kind'] === 'summary');
    expect(summary?.['nodesExplored']).toBe(6);
    expect(summary?.['prunedCount']).toBe(2);
    expect(summary?.['synthesisUsed']).toBe(false);
    const pruned = result.value.trace.filter((record) => record['kind'] === 'node' && record['pruned'] === true);
    expect(pruned).toHaveLength(2);
  });

  it('exits early when a candidate reaches the strong-score threshold', async () => {
    const generate = vi.fn(async (): Promise<Reply> =>
      reply(
        JSON.stringify([
          { thought: 'strong', tentativeConclusion: 'Strong answer' },
          { thought: 'weak', tentativeConclusion: 'Weak answer' },
        ]),
      ),
    );
    setReasoningCompletion(async (input) => {
      const system = systemOf(input);
      if (system.includes('tree-of-thought explorer')) return generate();
      return reply(
        JSON.stringify([
          { index: 0, score: 9, rationale: 'best' },
          { index: 1, score: 4, rationale: 'ok' },
        ]),
      );
    });

    const result = await tot.solve({ question: 'Early?', branchFactor: 2, maxDepth: 4 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('Strong answer');
    expect(generate).toHaveBeenCalledTimes(1);
    const summary = result.value.trace.find((record) => record['kind'] === 'summary');
    expect(summary?.['earlyExit']).toBe(true);
    expect(summary?.['depthsExplored']).toBe(1);
  });

  it('synthesizes a conclusion when no leaf carries one', async () => {
    setReasoningCompletion(async (input) => {
      const system = systemOf(input);
      if (system.includes('tree-of-thought explorer')) {
        return reply(JSON.stringify([{ thought: 'x', tentativeConclusion: '' }]));
      }
      if (system.includes('scoring stage of a tree-of-thought')) {
        return reply(JSON.stringify([{ index: 0, score: 6, rationale: 'ok' }]));
      }
      return reply(JSON.stringify({ conclusion: 'Synthesized from the path.' }));
    });

    const result = await tot.solve({ question: 'None?', maxDepth: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('Synthesized from the path.');
    expect(result.value.confidence).toBe(0.55);
    const summary = result.value.trace.find((record) => record['kind'] === 'summary');
    expect(summary?.['synthesisUsed']).toBe(true);
  });
});

describe('self consistency', () => {
  it('clusters normalized conclusions and takes the majority', async () => {
    const answers = ['Paris', 'paris.', 'PARIS!'];
    let call = 0;
    setReasoningCompletion(async () => cotStepReply('conclude', answers[Math.min(call++, answers.length - 1)]));

    const result = await sc.solve({ question: 'Capital?', rounds: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('Paris');
    expect(result.value.confidence).toBe(0.9);
    const tally = result.value.trace.find((record) => record['kind'] === 'tally');
    expect(tally?.['majorityRatio']).toBe(1);
    expect((tally?.['clusters'] as Array<{ count: number }> | undefined)?.[0]?.count).toBe(3);
    expect(tally?.['melded']).toBe(false);
  });

  it('melds the top candidates when no cluster reaches a majority', async () => {
    const answers = ['A', 'B', 'C'];
    let call = 0;
    setReasoningCompletion(async (input) => {
      if (systemOf(input).includes('consensus stage')) {
        return reply(JSON.stringify({ answer: 'Melded answer', tallyReasoning: 'subset' }));
      }
      return cotStepReply('conclude', answers[Math.min(call++, answers.length - 1)]);
    });

    const result = await sc.solve({ question: 'Split?', rounds: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('Melded answer');
    expect(result.value.confidence).toBe(0.6);
    const tally = result.value.trace.find((record) => record['kind'] === 'tally');
    expect(tally?.['melded']).toBe(true);
  });

  it('falls back to plurality with a discounted confidence when the meld is unparseable', async () => {
    const answers = ['A', 'B', 'C'];
    let call = 0;
    setReasoningCompletion(async (input) => {
      if (systemOf(input).includes('consensus stage')) return reply('no json here');
      return cotStepReply('conclude', answers[Math.min(call++, answers.length - 1)]);
    });

    const result = await sc.solve({ question: 'Split?', rounds: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('A');
    expect(result.value.confidence).toBe(0.22);
    expect(result.value.trace.some((record) => record['kind'] === 'note')).toBe(true);
  });

  it('reports no consensus when too few rounds succeed', async () => {
    setReasoningCompletion(async () => reply('not parseable'));
    const result = await sc.solve({ question: 'Broken?', rounds: 3 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('REASONING_NO_CONSENSUS');
    expect(result.error.details?.['roundsSucceeded']).toBe(0);
  });
});

describe('critic refine', () => {
  it('accepts a clean draft with a confidence bonus for remaining rounds', async () => {
    setReasoningCompletion(async (input) => {
      const system = systemOf(input);
      if (system.includes('chain-of-thought reasoning engine')) return cotStepReply('conclude', 'Clean draft.');
      if (system.includes('critic stage')) return reply('[]');
      return reply('should not refine');
    });

    const result = await criticRefine.solve({ question: 'Clean?', maxRounds: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('Clean draft.');
    expect(result.value.confidence).toBe(0.91);
    const outcome = result.value.trace.find((record) => record['kind'] === 'outcome');
    expect(outcome?.['accepted']).toBe(true);
  });

  it('refines a blocked draft and accepts the revision on the next round', async () => {
    let criticCall = 0;
    const refine = vi.fn(async (): Promise<Reply> => reply('Revised draft.'));
    setReasoningCompletion(async (input) => {
      const system = systemOf(input);
      if (system.includes('chain-of-thought reasoning engine')) return cotStepReply('conclude', 'First draft.');
      if (system.includes('critic stage')) {
        criticCall += 1;
        if (criticCall === 1) {
          return reply(JSON.stringify([{ issue: 'wrong value', severity: 'blocker', suggestion: 'correct it' }]));
        }
        return reply('[]');
      }
      if (system.includes('refine stage')) return refine();
      return reply('should not reach here');
    });

    const result = await criticRefine.solve({ question: 'Fix?', maxRounds: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toBe('Revised draft.');
    expect(result.value.confidence).toBe(0.88);
    expect(refine).toHaveBeenCalledTimes(1);
    const critiques = result.value.trace.filter((record) => record['kind'] === 'critique');
    expect(critiques).toHaveLength(2);
    expect(critiques[0]?.['refined']).toBe(true);
    expect(critiques[1]?.['accepted']).toBe(true);
  });

  it('returns an unresolved draft at reduced confidence after the final round', async () => {
    const refine = vi.fn(async (): Promise<Reply> => reply('Still contested.'));
    setReasoningCompletion(async (input) => {
      const system = systemOf(input);
      if (system.includes('chain-of-thought reasoning engine')) return cotStepReply('conclude', 'Contested draft.');
      if (system.includes('critic stage')) {
        return reply(JSON.stringify([{ issue: 'unproven claim', severity: 'major', suggestion: 'add evidence' }]));
      }
      if (system.includes('refine stage')) return refine();
      return reply('should not reach here');
    });

    const result = await criticRefine.solve({ question: 'Hard?', maxRounds: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.confidence).toBe(0.4);
    expect(refine).toHaveBeenCalledTimes(1);
    const outcome = result.value.trace.find((record) => record['kind'] === 'outcome');
    expect(outcome?.['accepted']).toBe(false);
    expect(outcome?.['unresolvedMajors']).toBe(1);
  });
});

describe('hypothesis search', () => {
  const generate = [
    { hypothesis: 'H1 explains it', falsifier: 'no pattern', rationale: 'evidence fits' },
    { hypothesis: 'H2 explains it', falsifier: 'no drift', rationale: 'partly fits' },
  ];

  it('ranks a supported hypothesis first and derives confidence from its power', async () => {
    setReasoningCompletion(async (input) => {
      if (systemOf(input).includes('abductive reasoning stage')) return reply(JSON.stringify(generate));
      return reply(
        JSON.stringify([
          { index: 0, explanatoryPower: 0.8, verdict: 'supported', contradictions: [] },
          { index: 1, explanatoryPower: 0.5, verdict: 'refuted', contradictions: ['evidence 1'] },
        ]),
      );
    });

    const result = await hypothesisSearch.solve({ question: 'Why?', evidence: ['evidence 1', 'evidence 2'] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toContain('H1 explains it');
    expect(result.value.confidence).toBe(0.68);
    const ranking = result.value.trace.find((record) => record['kind'] === 'ranking');
    expect(ranking?.['order']).toEqual([0, 1]);
    const outcome = result.value.trace.find((record) => record['kind'] === 'outcome');
    expect(outcome?.['branch']).toBe('supported');
  });

  it('names the strongest contradiction when every hypothesis is refuted', async () => {
    setReasoningCompletion(async (input) => {
      if (systemOf(input).includes('abductive reasoning stage')) return reply(JSON.stringify(generate));
      return reply(
        JSON.stringify([
          { index: 0, explanatoryPower: 0.7, verdict: 'refuted', contradictions: ['contradicts A'] },
          { index: 1, explanatoryPower: 0.4, verdict: 'refuted', contradictions: [] },
        ]),
      );
    });

    const result = await hypothesisSearch.solve({ question: 'Why?', evidence: ['evidence 1'] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conclusion).toContain('All 2 hypotheses were refuted');
    expect(result.value.conclusion).toContain('contradicts A');
    expect(result.value.confidence).toBe(0.21);
  });

  it('rejects a request without usable evidence', async () => {
    const result = await hypothesisSearch.solve({ question: 'Why?', evidence: ['  ', ''] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT');
  });
});

describe('prompts', () => {
  it('builds system/user message pairs and clamps self-consistency variants', () => {
    const messages = promptMessages({ system: 'sys', user: 'usr' });
    expect(messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ]);
    expect(scVariant(0).label).toBe(scVariant(1).label);
    expect(scVariant(99).label).toBe(scVariant(5).label);
    expect(SCHEMA_HINTS.cotStep).toContain('action');
    expect(PROMPT_COST_MODEL.cotStep.role).toBe('reasoner');
  });
});
