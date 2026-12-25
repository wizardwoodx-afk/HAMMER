// Self-consistency aggregation (MASS + Wang et al. self-consistency):
// combine answers from multiple roles/runs via exact-match voting, normalized
// voting, or token-weighted voting; supports tie-breaking and confidence.

export type AggregationMode = 'exact-vote' | 'normalized-vote' | 'weighted-vote';

export interface AnswerVote {
  readonly role: string;
  readonly answer: string;
  readonly weight?: number; // used by weighted-vote
}

export interface VoteAggregationResult {
  readonly answer: string;
  readonly votes: number;
  readonly share: number; // winning share 0..1
  readonly distribution: ReadonlyArray<{ answer: string; count: number; share: number }>;
  readonly tie: boolean;
}

/** Normalize an answer for equivalence comparison: trim, lowercase, collapse whitespace/quotes/punct. */
export function normalizeAnswerText(answer: string): string {
  return answer
    .toLowerCase()
    .replace(/[`"'\u2018\u2019\u201c\u201d]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+\s*$/, '')
    .trim();
}

/** Extract a final answer heuristically: last "ANSWER:" or last non-empty line. */
export function extractFinalAnswer(text: string): string {
  const matches = [...text.matchAll(/answer\s*[:\-]\s*(.+)$/gim)];
  if (matches.length > 0) return matches.at(-1)![1]!.trim();
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  return lines.at(-1) ?? text.trim();
}

/**
 * Aggregate candidate answers. Exact voting groups by normalized equality;
 * weighted voting sums optional weights; normalized voting additionally
 * strips trailing enumerations ("(a)", "1.") before grouping.
 */
export function aggregateVotes(
  votes: readonly AnswerVote[],
  mode: AggregationMode = 'exact-vote',
): VoteAggregationResult {
  if (votes.length === 0) {
    return { answer: '', votes: 0, share: 0, distribution: [], tie: false };
  }
  const keyFor = (answer: string): string => {
    let k = normalizeAnswerText(answer);
    if (mode === 'normalized-vote') k = k.replace(/^\(?[a-z0-9]{1,2}[\).:]\s*/i, '');
    return k;
  };

  const groups = new Map<string, { answer: string; count: number; weight: number }>();
  for (const v of votes) {
    const key = keyFor(v.answer);
    const g = groups.get(key) ?? { answer: v.answer, count: 0, weight: 0 };
    g.count += 1;
    g.weight += mode === 'weighted-vote' ? (v.weight ?? 1) : 1;
    groups.set(key, g);
  }

  const entries = [...groups.values()];
  const top = Math.max(...entries.map((e) => (mode === 'weighted-vote' ? e.weight : e.count)));
  const winners = entries.filter((e) => (mode === 'weighted-vote' ? e.weight : e.count) === top);
  // determinstic pick: highest count then lexicographically smallest original answer
  const winner = winners.sort((a, b) => b.count - a.count || a.answer.localeCompare(b.answer))[0]!;

  const total = votes.length;
  return {
    answer: winner.answer,
    votes: winner.count,
    share: mode === 'weighted-vote' ? winner.weight / Math.max(1, entries.reduce((s, e) => s + e.weight, 0)) : winner.count / total,
    distribution: entries
      .sort((a, b) => b.count - a.count || a.answer.localeCompare(b.answer))
      .map((e) => ({ answer: e.answer, count: e.count, share: e.count / total })),
    tie: winners.length > 1,
  };
}

/** Confidence gate: aggregate only if winning share >= threshold, else null. */
export function consensusOrAbstain(
  votes: readonly AnswerVote[],
  threshold: number,
  mode: AggregationMode = 'exact-vote',
): VoteAggregationResult | null {
  const result = aggregateVotes(votes, mode);
  if (result.share < threshold) return null;
  return result;
}

/**
 * Majority-vote across repeated team rollouts (self-consistency sampling):
 * pass k rollout answers, optionally weighting by outcome score.
 */
export function selfConsistency(
  answers: readonly { answer: string; score?: number }[],
  mode: AggregationMode = 'exact-vote',
): VoteAggregationResult {
  const votes: AnswerVote[] = answers.map((a, i) => ({
    role: `run_${i}`,
    answer: a.answer,
    weight: mode === 'weighted-vote' ? Math.max(0.01, a.score ?? 1) : undefined,
  }));
  return aggregateVotes(votes, mode);
}
