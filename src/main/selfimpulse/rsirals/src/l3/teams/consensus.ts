// Team answer aggregation strategies (MASS): deterministic combiners that
// turn a team's message trace into a single answer — judge pick, majority
// vote over normalized answers, weighted-by-role, and longest-critique-aware.

import type { TeamMessage, TeamRolloutResult } from '../types.js';

export type AggregationStrategy = 'last-answer' | 'judge-pick' | 'majority-vote' | 'longest-substantive';

export interface AggregationResult {
  readonly answer: string;
  readonly strategy: AggregationStrategy;
  readonly candidates: ReadonlyArray<{ readonly role: string; readonly content: string; readonly votes: number }>;
}

const ANSWER_KINDS = new Set(['answer', 'synthesis']);

function candidateMessages(trace: readonly TeamMessage[], answerRoles: readonly string[]): TeamMessage[] {
  const answerSet = new Set(answerRoles);
  return trace.filter((m) => ANSWER_KINDS.has(m.kind) || answerSet.has(m.from));
}

/** Normalize an answer for voting (lowercase, collapse whitespace, strip filler). */
export function normalizeAnswer(text: string): string {
  return text
    .toLowerCase()
    .replace(/^(final answer|answer|final)\s*[:\-]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Aggregate per strategy. */
export function aggregateAnswers(
  trace: readonly TeamMessage[],
  answerRoles: readonly string[],
  strategy: AggregationStrategy = 'last-answer',
): AggregationResult {
  const candidates = candidateMessages(trace, answerRoles);
  if (candidates.length === 0) {
    return { answer: '', strategy, candidates: [] };
  }

  switch (strategy) {
    case 'last-answer':
      return { answer: candidates.at(-1)!.content, strategy, candidates: candidates.map(toCandidate) };

    case 'judge-pick': {
      const judgeRoles = new Set(['judge', 'synthesizer', 'manager', ...answerRoles]);
      const judgeMessages = candidates.filter((m) => judgeRoles.has(m.from));
      const chosen = (judgeMessages.length > 0 ? judgeMessages : candidates).at(-1)!;
      return { answer: chosen.content, strategy, candidates: candidates.map(toCandidate) };
    }

    case 'majority-vote': {
      const votes = new Map<string, { content: string; count: number; role: string }>();
      for (const m of candidates) {
        const key = normalizeAnswer(m.content);
        if (key.length === 0) continue;
        const entry = votes.get(key);
        if (entry) entry.count += 1;
        else votes.set(key, { content: m.content, count: 1, role: m.from });
      }
      const ranked = [...votes.values()].sort((a, b) => b.count - a.count);
      const winner = ranked[0] ?? { content: candidates.at(-1)!.content, count: 1, role: candidates.at(-1)!.from };
      return {
        answer: winner.content,
        strategy,
        candidates: ranked.map((v) => ({ role: v.role, content: v.content, votes: v.count })),
      };
    }

    case 'longest-substantive': {
      const sorted = [...candidates].sort((a, b) => substantiveScore(b) - substantiveScore(a));
      return { answer: sorted[0].content, strategy, candidates: candidates.map(toCandidate) };
    }
  }
}

function toCandidate(m: TeamMessage) {
  return { role: m.from, content: m.content, votes: 1 };
}

/** Substantiveness: rewards digits, structure, length — heuristic answer quality. */
export function substantiveScore(message: TeamMessage): number {
  const digits = (message.content.match(/\d+/g) ?? []).length;
  const structure = (message.content.match(/\n|Step \d|\d\./g) ?? []).length;
  return message.tokens + digits * 2 + structure;
}

/** Convenience: aggregate directly over a rollout result. */
export function aggregateRollout(rollout: TeamRolloutResult, answerRoles: readonly string[], strategy?: AggregationStrategy): AggregationResult {
  return aggregateAnswers(rollout.messages, answerRoles, strategy ?? 'last-answer');
}

/** Consensus strength: fraction of candidate answers agreeing with the winner. */
export function consensusStrength(result: AggregationResult): number {
  if (result.candidates.length <= 1) return 1;
  const winnerKey = normalizeAnswer(result.answer);
  const agreeing = result.candidates.filter((c) => normalizeAnswer(c.content) === winnerKey).length;
  return agreeing / result.candidates.length;
}
