/**
 * Retrieval diagnostics: explains WHY the hybrid retriever returned its
 * results — per-skill semantic/lexical/decay contributions, task-type boost,
 * filters that removed candidates and the final ranking arithmetic. Consumed
 * by the CLI `why` command and L4 harness debugging.
 */
import type { SkillEntry, SkillQuery } from '../schemas/skill.js';
import { cosine, clamp, tokenize } from '../utils.js';

export interface ScoreContribution {
  skillId: string;
  name: string;
  status: SkillEntry['status'];
  semanticScore: number;
  lexicalScore: number;
  successRate: number;
  /** Task-type exact match boost applied by the retriever (1 or boosted). */
  taskTypeBoost: number;
  /** Final combined score (weights applied, clamped to [0,1]). */
  finalScore: number;
  /** Would the skill have been eligible under the query filters? */
  eligible: boolean;
  /** Which filter excluded the skill (when ineligible). */
  excludedBy?: string;
  /** Token cost of injecting the current body. */
  bodyTokens: number;
}

export interface RetrievalExplanation {
  query: string;
  taskType?: string;
  semanticWeight: number;
  lexicalWeight: number;
  /** Library size scanned. */
  scanned: number;
  /** Candidates eligible under filters before ranking. */
  eligible: number;
  /** Skills actually returned (top-k). */
  returned: number;
  contributions: ScoreContribution[];
  /** Mean body token cost of the returned set. */
  meanBodyTokens: number;
}

/** Cosine similarity between the query and the skill's stored embedding. */
function semanticScoreOf(entry: SkillEntry, queryEmbedding: number[] | null): number {
  if (!queryEmbedding || queryEmbedding.length === 0 || entry.embedding.length === 0) return 0;
  return clamp(cosine(queryEmbedding, entry.embedding), 0, 1);
}

/** Lexical (token-overlap BM25-lite) score between query text and skill text. */
function lexicalScoreOf(entry: SkillEntry, queryTokens: string[]): number {
  const doc = tokenize(
    `${entry.metadata.name} ${entry.metadata.description} ${entry.metadata.trigger}`,
  );
  if (doc.length === 0 || queryTokens.length === 0) return 0;
  const docSet = new Set(doc);
  let hit = 0;
  for (const t of queryTokens) if (docSet.has(t)) hit++;
  const overlap = hit / queryTokens.length;
  // Length normalization: shorter docs matching fully score higher.
  const lengthPenalty = clamp(doc.length / 40, 0.6, 1);
  return clamp(overlap * lengthPenalty, 0, 1);
}

/**
 * Explain a retrieval against the full library snapshot. `returnedIds` are the
 * retriever's actual top-k; `queryEmbedding` is the embedded query (null when
 * no embedding provider is wired).
 */
export function explainRetrieval(
  query: SkillQuery,
  library: SkillEntry[],
  returnedIds: string[],
  queryEmbedding: number[] | null,
): RetrievalExplanation {
  const semanticWeight = query.semanticWeight ?? 0.7;
  const lexicalWeight = 1 - semanticWeight;
  const queryTokens = tokenize(query.text);
  const contributions: ScoreContribution[] = [];
  const returnedSet = new Set(returnedIds.slice(0, query.limit));
  let eligibleCount = 0;
  let bodyTokenSum = 0;

  for (const entry of library) {
    const sem = semanticScoreOf(entry, queryEmbedding);
    const lex = lexicalScoreOf(entry, queryTokens);
    const apps = entry.usage.applications;
    const successRate = apps === 0 ? 0 : entry.usage.successes / apps;
    const taskTypeBoost = query.taskType && entry.metadata.taskType === query.taskType ? 1.1 : 1;
    let final = (semanticWeight * sem + lexicalWeight * lex) * taskTypeBoost;
    // Usage-quality multiplier (mirrors the retriever's scoring heuristics).
    final *= entry.status === 'active' ? 1 : entry.status === 'draft' ? 0.9 : 0.5;
    final *= apps === 0 ? 1 : clamp(0.5 + successRate / 2, 0.5, 1);
    final = clamp(final, 0, 1);

    let eligible = true;
    let excludedBy: string | undefined;
    if (!query.includeDeprecated && (entry.status === 'deprecated' || entry.status === 'merged')) {
      eligible = false;
      excludedBy = `status=${entry.status}`;
    } else if (!query.includeMeta && entry.metadata.isMeta) {
      eligible = false;
      excludedBy = 'meta-skill excluded';
    } else if (query.minSuccessRate > 0 && entry.status === 'active' && successRate < query.minSuccessRate) {
      eligible = false;
      excludedBy = `successRate ${successRate.toFixed(2)} < ${query.minSuccessRate}`;
    } else if (query.tags && query.tags.length > 0 && !query.tags.some((t) => entry.metadata.tags.includes(t))) {
      eligible = false;
      excludedBy = `tags [${entry.metadata.tags.join(',')}] miss [${query.tags.join(',')}]`;
    }
    if (eligible) eligibleCount++;
    const bodyTokens = Math.ceil((entry.versions[entry.versions.length - 1]?.body.length ?? 0) / 4);
    if (returnedSet.has(entry.id)) bodyTokenSum += bodyTokens;
    contributions.push({
      skillId: entry.id,
      name: entry.metadata.name,
      status: entry.status,
      semanticScore: Number(sem.toFixed(3)),
      lexicalScore: Number(lex.toFixed(3)),
      successRate: Number(successRate.toFixed(3)),
      taskTypeBoost,
      finalScore: Number(final.toFixed(3)),
      eligible,
      excludedBy,
      bodyTokens,
    });
  }

  contributions.sort((a, b) => b.finalScore - a.finalScore);
  const returned = contributions.filter((c) => returnedSet.has(c.skillId));
  return {
    query: query.text,
    taskType: query.taskType,
    semanticWeight,
    lexicalWeight,
    scanned: library.length,
    eligible: eligibleCount,
    returned: returnedIds.length,
    contributions,
    meanBodyTokens:
      returned.length === 0 ? 0 : Math.round(bodyTokenSum / returned.length),
  };
}

/** Render the explanation as a compact debug string (one line per skill). */
export function renderExplanation(explanation: RetrievalExplanation, top = 10): string {
  const lines: string[] = [];
  lines.push(
    `retrieval: scanned=${explanation.scanned} eligible=${explanation.eligible} returned=${explanation.returned} ` +
      `weights sem=${explanation.semanticWeight}/lex=${explanation.lexicalWeight.toFixed(2)}` +
      (explanation.taskType ? ` taskType=${explanation.taskType}` : ''),
  );
  for (const c of explanation.contributions.slice(0, top)) {
    lines.push(
      `${c.eligible ? '✓' : '✗'} ${c.name} final=${c.finalScore.toFixed(3)} ` +
        `(sem=${c.semanticScore} lex=${c.lexicalScore} success=${c.successRate} boost=${c.taskTypeBoost})` +
        (c.excludedBy ? ` excluded-by: ${c.excludedBy}` : ''),
    );
  }
  return lines.join('\n');
}
