// ============================================================================
// DEEP REASONING — tree-of-thought engine (beam search over thought branches)
// ----------------------------------------------------------------------------
// Beam search with explicit generate/score/advance phases per depth level:
//
//   for depth = 1..maxDepth:
//     1. GENERATE — one completeJson call per beam node (parent), producing
//        up to branchFactor candidate continuations, each carrying a
//        tentative conclusion for the branch.
//     2. SCORE   — exactly ONE call for ALL new candidates at this depth, on
//        the cheap `fast` model: ranking needs discrimination, not
//        composition. One call, not one per candidate, because scoring volume
//        (candidates x depths) is what dominates tree-of-thought cost.
//     3. EARLY EXIT — any candidate scoring >= 9 with a usable tentative
//        conclusion ends the search immediately.
//     4. ADVANCE — keep the top beamWidth by score; the rest are pruned.
//        No advance happens at the final depth (the survivors are leaves).
//
// Final answer: the best-scoring leaf's tentative conclusion; when no leaf
// carries one, a single synthesis call builds the conclusion from the best
// explored path (confidence 0.55 — one hop further from evidence).
//
// Degradation: the partial tree is kept on the error details and surfaced. A
// single parent failing generation is NOT fatal — the rest of the beam
// continues; only total failure at a depth (or a failed batch score) fails.
// ============================================================================

import { completeJson } from './llm';
import { TOT_BEAM_WIDTH, TOT_BRANCH_FACTOR, TOT_MAX_DEPTH } from '../shared/domainConstants';
import {
  domainError,
  err,
  ok,
  persistReasoningTrace,
  type ErrorCode,
  type ReasoningOutcome,
  type Result,
  type TraceRecord,
} from './types';
import {
  PROMPT_COST_MODEL,
  SCHEMA_HINTS,
  promptMessages,
  totConcludePrompt,
  totGeneratePrompt,
  totScorePrompt,
} from './prompts';
import type { TotScoreCandidate } from './prompts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface TotSolveInput {
  readonly question: string;
  readonly workspaceId?: string;
  readonly runId?: string;
  /** Beam width; default TOT_BEAM_WIDTH (3), validated to an integer in [1, 5]. */
  readonly beamWidth?: number;
  /** Search depth; default TOT_MAX_DEPTH (4), validated to an integer in [1, 6]. */
  readonly maxDepth?: number;
  /** Candidates per parent; default TOT_BRANCH_FACTOR (3), validated to [1, 5]. */
  readonly branchFactor?: number;
}

/**
 * One node of the explored thought tree. Fully readonly: nodes are constructed
 * once, AFTER scoring, so every holder of a node sees its final score.
 */
export type ThoughtNode = {
  readonly id: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly thought: string;
  readonly tentativeConclusion: string;
  readonly score: number;
  readonly rationale: string;
  /** Thoughts from root to this node inclusive. */
  readonly path: ReadonlyArray<string>;
};

/** A generated candidate awaiting its score. */
interface DraftCandidate {
  readonly parent: ThoughtNode;
  readonly thought: string;
  readonly tentativeConclusion: string;
}

// ---------------------------------------------------------------------------
// Tuning constants & bounds
// ---------------------------------------------------------------------------

const BEAM_BOUNDS: Readonly<[number, number]> = [1, 5];
const DEPTH_BOUNDS: Readonly<[number, number]> = [1, 6];
const BRANCH_BOUNDS: Readonly<[number, number]> = [1, 5];
/** A candidate at or above this score with a conclusion ends the search. */
const EARLY_EXIT_SCORE = 9;
const THOUGHT_CAP = 1_500;
const CONCLUSION_CAP = 3_000;
const RATIONALE_CAP = 200;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

function inBounds(value: number, bounds: Readonly<[number, number]>): boolean {
  return Number.isInteger(value) && value >= bounds[0] && value <= bounds[1];
}

/** Longest common prefix of the parent paths — the batch-scoring banner. */
function longestCommonPrefix(paths: ReadonlyArray<ReadonlyArray<string>>): string[] {
  if (paths.length === 0) return [];
  let shared = 0;
  const first = paths[0];
  if (first === undefined) return [];
  for (;;) {
    const head = first[shared];
    if (head === undefined) break;
    const agrees = paths.every((path) => path[shared] === head);
    if (!agrees) break;
    shared += 1;
  }
  return first.slice(0, shared);
}

// ---------------------------------------------------------------------------
// Response narrowing
// ---------------------------------------------------------------------------

interface RawCandidateShape {
  readonly thought: string;
  readonly tentativeConclusion: string;
}

function isRawCandidate(value: unknown): value is RawCandidateShape {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec['thought'] === 'string' && rec['thought'].trim().length > 0 && typeof rec['tentativeConclusion'] === 'string';
}

interface RawScoreShape {
  readonly index: number;
  readonly score: number;
  readonly rationale: string;
}

function isRawScore(value: unknown): value is RawScoreShape {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  const index = rec['index'];
  const score = rec['score'];
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && typeof score === 'number' && Number.isFinite(score);
}

// ---------------------------------------------------------------------------
// The tree-of-thought engine
// ---------------------------------------------------------------------------

export const tot = {
  /**
   * Solve a question by beam search over thought branches.
   *
   * Confidence: 0.1 + 0.08 * winningScore, clamped to [0.5, 0.9] — the score
   * is the search's own judgment of the branch. A synthesized conclusion (no
   * leaf carried one) is a fixed 0.55: one model hop further from the scored
   * evidence than a leaf conclusion.
   */
  async solve(input: TotSolveInput): Promise<Result<ReasoningOutcome>> {
    const startedAt = Date.now();
    const question = input.question.trim();
    if (question.length === 0) {
      return err(domainError('INVALID_INPUT', 'tot.solve requires a non-empty question.', { details: { field: 'question' } }));
    }
    const beamWidth = input.beamWidth ?? TOT_BEAM_WIDTH;
    const maxDepth = input.maxDepth ?? TOT_MAX_DEPTH;
    const branchFactor = input.branchFactor ?? TOT_BRANCH_FACTOR;
    if (!inBounds(beamWidth, BEAM_BOUNDS) || !inBounds(maxDepth, DEPTH_BOUNDS) || !inBounds(branchFactor, BRANCH_BOUNDS)) {
      return err(domainError('INVALID_INPUT', `tot.solve bounds: beamWidth in [1,5] (got ${beamWidth}), maxDepth in [1,6] (got ${maxDepth}), branchFactor in [1,5] (got ${branchFactor}).`, { details: { beamWidth, maxDepth, branchFactor } }));
    }

    const generateCost = PROMPT_COST_MODEL.totGenerate;
    const scoreCost = PROMPT_COST_MODEL.totScore;
    const concludeCost = PROMPT_COST_MODEL.totConclude;

    const root: ThoughtNode = {
      id: 't0',
      parentId: null,
      depth: 0,
      thought: '(question)',
      tentativeConclusion: '',
      score: 0,
      rationale: '(root — not scored)',
      path: [],
    };
    const allNodes: ThoughtNode[] = [root];
    const prunedIds = new Set<string>();
    let frontier: ThoughtNode[] = [root];
    let nodeCounter = 0;
    let prunedCount = 0;
    let tokensUsed = 0;
    let depthsExplored = 0;

    const degrade = async (
      code: ErrorCode,
      message: string,
      retryable: boolean,
      extra?: Record<string, string | number | boolean | null>,
    ): Promise<Result<ReasoningOutcome>> => {
      const durationMs = Date.now() - startedAt;
      const records: TraceRecord[] = nodeRecords(allNodes, prunedIds);
      records.push({
        kind: 'summary',
        depthsExplored,
        nodesExplored: allNodes.length - 1,
        prunedCount,
        earlyExit: false,
        chosenNodeId: null,
        synthesisUsed: false,
        failed: true,
        tokensUsed,
      });
      await persistReasoningTrace({
        strategy: 'tree_of_thought',
        question,
        trace: records,
        conclusion: '',
        confidence: 0,
        tokensUsed,
        durationMs,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
      });
      const details: Record<string, string | number | boolean | null> = {
        strategy: 'tree_of_thought',
        depthReached: depthsExplored,
        nodesExplored: allNodes.length - 1,
        prunedCount,
        tokensUsed,
        ...(extra ?? {}),
      };
      return err(domainError(code, message, { details, retryable }));
    };

    for (let depth = 1; depth <= maxDepth; depth += 1) {
      const drafts: DraftCandidate[] = [];
      let lastFailure: { code: ErrorCode; message: string; retryable: boolean } | null = null;
      let parentsFailed = 0;

      for (const parent of frontier) {
        const prompt = totGeneratePrompt(question, parent.path);
        const response = await completeJson<unknown>({
          messages: promptMessages(prompt),
          schemaHint: SCHEMA_HINTS.totGenerate,
          role: generateCost.role,
          maxTokens: generateCost.maxTokens,
          temperature: generateCost.temperature,
          runId: input.runId ?? null,
        });
        if (!response.ok) {
          parentsFailed += 1;
          lastFailure = { code: response.error.code, message: response.error.message, retryable: response.error.retryable };
          continue;
        }
        tokensUsed += response.value.usage.tokensIn + response.value.usage.tokensOut;
        const parsed = response.value.parsed;
        if (parsed === null || !Array.isArray(parsed)) {
          parentsFailed += 1;
          lastFailure = { code: 'MODEL_UNAVAILABLE', message: 'generate response was not a JSON array', retryable: true };
          continue;
        }
        const parentDrafts: DraftCandidate[] = [];
        for (const entry of parsed) {
          if (parentDrafts.length >= branchFactor) break;
          if (!isRawCandidate(entry)) continue;
          parentDrafts.push({
            parent,
            thought: clip(entry.thought.trim(), THOUGHT_CAP),
            tentativeConclusion: clip(entry.tentativeConclusion.trim(), CONCLUSION_CAP),
          });
        }
        drafts.push(...parentDrafts);
      }
      if (drafts.length === 0) {
        return degrade(
          lastFailure ? lastFailure.code : 'MODEL_UNAVAILABLE',
          `tot depth ${depth}: every beam parent failed to generate candidates (${lastFailure ? lastFailure.message : 'no calls made'}).`,
          lastFailure ? lastFailure.retryable : true,
          { failedAtDepth: depth, parentsFailed },
        );
      }

      const scoreContexts: TotScoreCandidate[] = drafts.map((draft) => ({
        parentPath: draft.parent.path,
        thought: draft.thought,
        tentativeConclusion: draft.tentativeConclusion,
      }));
      const sharedPath = longestCommonPrefix(drafts.map((draft) => draft.parent.path));
      const scorePrompt = totScorePrompt(question, sharedPath, scoreContexts);
      const scoreResponse = await completeJson<unknown>({
        messages: promptMessages(scorePrompt),
        schemaHint: SCHEMA_HINTS.totScore,
        role: scoreCost.role,
        maxTokens: scoreCost.maxTokens,
        temperature: scoreCost.temperature,
        runId: input.runId ?? null,
      });
      if (!scoreResponse.ok) {
        return degrade(
          scoreResponse.error.code,
          `tot depth ${depth}: batch scoring failed: ${scoreResponse.error.message}`,
          scoreResponse.error.retryable,
          { failedAtDepth: depth },
        );
      }
      tokensUsed += scoreResponse.value.usage.tokensIn + scoreResponse.value.usage.tokensOut;
      const scoreParsed = scoreResponse.value.parsed;
      if (scoreParsed === null || !Array.isArray(scoreParsed) || scoreParsed.length === 0) {
        return degrade(
          'MODEL_UNAVAILABLE',
          `tot depth ${depth}: scoring response was not a usable JSON array of scores.`,
          true,
          { failedAtDepth: depth },
        );
      }

      const scoresByIndex = new Map<number, { score: number; rationale: string }>();
      for (const entry of scoreParsed) {
        if (!isRawScore(entry) || entry.index >= drafts.length) continue;
        const rationale = typeof entry.rationale === 'string' ? clip(entry.rationale.trim(), RATIONALE_CAP) : '';
        scoresByIndex.set(entry.index, { score: round2(clamp(entry.score, 0, 10)), rationale });
      }
      if (scoresByIndex.size === 0) {
        return degrade('MODEL_UNAVAILABLE', `tot depth ${depth}: no valid score entries in the scoring response.`, true, { failedAtDepth: depth });
      }

      const newNodes: ThoughtNode[] = drafts.map((draft, index) => {
        const scored = scoresByIndex.get(index);
        nodeCounter += 1;
        return {
          id: `t${nodeCounter}`,
          parentId: draft.parent.id,
          depth,
          thought: draft.thought,
          tentativeConclusion: draft.tentativeConclusion,
          score: scored ? scored.score : 0,
          rationale: scored ? scored.rationale : 'not scored by model',
          path: [...draft.parent.path, draft.thought],
        };
      });
      for (const node of newNodes) {
        allNodes.push(node);
      }
      depthsExplored = depth;

      let earlyNode: ThoughtNode | null = null;
      for (const node of newNodes) {
        if (node.score >= EARLY_EXIT_SCORE && node.tentativeConclusion.length > 0) {
          if (earlyNode === null || node.score > earlyNode.score) earlyNode = node;
        }
      }
      if (earlyNode !== null) {
        return finish(earlyNode.tentativeConclusion, earlyNode, false, newNodes);
      }

      if (depth < maxDepth) {
        const ordered = [...newNodes].sort((a, b) => b.score - a.score);
        const kept = ordered.slice(0, beamWidth);
        const keptIds = new Set(kept.map((node) => node.id));
        for (const node of newNodes) {
          if (!keptIds.has(node.id)) prunedIds.add(node.id);
        }
        prunedCount += newNodes.length - kept.length;
        frontier = kept;
      }
    }

    const leaves = frontier;
    const concluding = leaves.filter((node) => node.tentativeConclusion.length > 0);
    if (concluding.length > 0) {
      let best: ThoughtNode | null = null;
      for (const node of concluding) {
        if (best === null || node.score > best.score) best = node;
      }
      if (best !== null) {
        return finish(best.tentativeConclusion, best, false, leaves);
      }
    }

    let bestPathNode: ThoughtNode | null = null;
    for (const node of allNodes) {
      if (node === root) continue;
      if (bestPathNode === null) {
        bestPathNode = node;
        continue;
      }
      if (node.score > bestPathNode.score || (node.score === bestPathNode.score && node.depth > bestPathNode.depth)) {
        bestPathNode = node;
      }
    }
    if (bestPathNode === null) {
      return degrade('INTERNAL', 'tot.search explored zero nodes; cannot select a best path.', false, {});
    }
    const concludePrompt = totConcludePrompt(question, bestPathNode.path);
    const concludeResponse = await completeJson<unknown>({
      messages: promptMessages(concludePrompt),
      schemaHint: SCHEMA_HINTS.totConclude,
      role: concludeCost.role,
      maxTokens: concludeCost.maxTokens,
      temperature: concludeCost.temperature,
      runId: input.runId ?? null,
    });
    if (!concludeResponse.ok) {
      return degrade(concludeResponse.error.code, `tot synthesis call failed: ${concludeResponse.error.message}`, concludeResponse.error.retryable, { failedAtDepth: depthsExplored + 1 });
    }
    tokensUsed += concludeResponse.value.usage.tokensIn + concludeResponse.value.usage.tokensOut;
    const concludeParsed = concludeResponse.value.parsed;
    const concludeRaw =
      concludeParsed !== null && typeof concludeParsed === 'object' && !Array.isArray(concludeParsed)
        ? (concludeParsed as Record<string, unknown>)['conclusion']
        : undefined;
    if (typeof concludeRaw !== 'string' || concludeRaw.trim().length === 0) {
      return degrade('MODEL_UNAVAILABLE', 'tot synthesis response was not parseable as {conclusion}.', true, { failedAtDepth: depthsExplored + 1 });
    }

    return finish(clip(concludeRaw.trim(), CONCLUSION_CAP), bestPathNode, true, leaves);

    async function finish(
      conclusion: string,
      chosen: ThoughtNode,
      synthesisUsed: boolean,
      leavesAtEnd: ReadonlyArray<ThoughtNode>,
    ): Promise<Result<ReasoningOutcome>> {
      const confidence = synthesisUsed ? 0.55 : round2(clamp(0.1 + 0.08 * chosen.score, 0.5, 0.9));
      const durationMs = Date.now() - startedAt;
      const records = nodeRecords(allNodes, prunedIds);
      records.push({
        kind: 'summary',
        depthsExplored,
        nodesExplored: allNodes.length - 1,
        prunedCount,
        earlyExit: !synthesisUsed,
        chosenNodeId: chosen.id,
        chosenPath: chosen.path.map((thought) => clip(thought, 200)),
        synthesisUsed,
        leafCount: leavesAtEnd.length,
        tokensUsed,
      });
      await persistReasoningTrace({
        strategy: 'tree_of_thought',
        question,
        trace: records,
        conclusion,
        confidence,
        tokensUsed,
        durationMs,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
      });
      return ok({
        conclusion,
        confidence,
        strategy: 'tree_of_thought',
        trace: records,
        tokensUsed,
        durationMs,
        traceId: 'unpersisted',
      });
    }
  },
};

// ---------------------------------------------------------------------------
// Trace rendering
// ---------------------------------------------------------------------------

type TotNodeRecord = {
  kind: 'node';
  id: string;
  parentId: string | null;
  depth: number;
  thought: string;
  hasConclusion: boolean;
  score: number;
  rationale: string;
  pruned: boolean;
};

function nodeRecords(nodes: ReadonlyArray<ThoughtNode>, prunedIds: ReadonlySet<string>): TraceRecord[] {
  const records: TraceRecord[] = [];
  for (const node of nodes) {
    const record: TotNodeRecord = {
      kind: 'node',
      id: node.id,
      parentId: node.parentId,
      depth: node.depth,
      thought: clip(node.thought, 400),
      hasConclusion: node.tentativeConclusion.length > 0,
      score: node.score,
      rationale: clip(node.rationale, RATIONALE_CAP),
      pruned: prunedIds.has(node.id),
    };
    records.push(record);
  }
  return records;
}
