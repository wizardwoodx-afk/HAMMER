/**
 * Prompt templates for the L1 reflection stack. Faithful to Reflexion
 * (arXiv:2303.11366) self-critique format and the reflection taxonomy of
 * arXiv:2607.13104. All templates are pure string builders — no I/O.
 */
import { renderTranscript } from '../episodes/lifecycle.js';
import { truncate } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';

/** System prompt for post-episode self-critique (Reflexion §3). */
export const SELF_CRITIQUE_SYSTEM = `You are a rigorous self-reflection engine for an autonomous agent.
Given an episode transcript, you:
1. Classify the outcome (success / failure / partial) and whether it matches the reported one.
2. Diagnose concrete mistakes and their causes (be specific to steps).
3. Extract reusable, generalizable lessons as short imperative bullets.
4. Propose "trigger -> procedure" skill candidates: a situation that triggers the skill,
   and a step-by-step reusable procedure that would improve performance in that situation.
Skills must be GENERAL (not episode-specific), actionable, and validated against the transcript.
Output STRICT JSON matching the provided schema. No prose outside JSON.`;

/** Build the user message for post-episode self-critique. */
export function buildSelfCritiquePrompt(episode: EpisodeRecord, budget = 8000): string {
  return [
    `TASK TYPE: ${episode.taskType}`,
    `TASK INPUT: ${truncate(episode.taskInput, 1500)}`,
    `REPORTED OUTCOME: ${episode.outcome}${episode.reward !== undefined ? ` (reward ${episode.reward})` : ''}`,
    '',
    'EPISODE TRANSCRIPT:',
    renderTranscript(episode, budget),
    '',
    'Respond with JSON: {"verdict": "success_confirmed"|"failure_diagnosed"|"needs_retry"|"uncertain",',
    ' "lessons": string[], "candidates": [{"name","description","trigger","procedure","taskType"?,',
    ' "confidence", "origin", "evidenceSteps": number[], "tags": string[]}]}.',
    'Candidates from failures must have origin="failure". evidenceSteps are transcript step indices.',
  ].join('\n');
}

/** System prompt for skill candidate extraction over MULTIPLE episodes (SAGE Generation). */
export const SKILL_EXTRACTION_SYSTEM = `You distill multiple similar episodes into reusable skills.
A skill is: a name (kebab-case), a trigger condition (when it applies), and a procedure
(ordered steps an agent can follow). Prefer few, high-value, general skills over many narrow ones.
Reject anything that only worked by luck or is episode-specific. Output STRICT JSON.`;

/** Build the multi-episode extraction prompt (SAGE Generation op input). */
export function buildSkillExtractionPrompt(
  taskType: string,
  episodes: EpisodeRecord[],
  budget = 10_000,
): string {
  const parts = episodes.map((e, i) => {
    return [
      `--- EPISODE ${i + 1} (${e.outcome}${e.reward !== undefined ? `, reward ${e.reward}` : ''}) ---`,
      truncate(e.taskInput, 600),
      renderTranscript(e, Math.max(1500, Math.floor(budget / Math.max(1, episodes.length)))),
    ].join('\n');
  });
  return [
    `TASK TYPE: ${taskType}`,
    '',
    ...parts,
    '',
    'Respond with JSON: {"candidates": [{"name","description","trigger","procedure","confidence",',
    ' "origin","evidenceSteps": number[], "tags": string[]}]}.',
    'Only propose skills supported by at least one episode transcript; cite step indices in evidenceSteps.',
  ].join('\n');
}

/** System prompt for per-step credit assignment. */
export const CREDIT_ASSIGNMENT_SYSTEM = `You assign per-step credit for an agent episode.
For each step output a credit in [-1,1]: positive when the step moved the task toward success,
negative when it caused or prolonged failure, ~0 when neutral. Ground every score in the
transcript (e.g. "step 3 called the wrong tool"). Output STRICT JSON.`;

export function buildCreditAssignmentPrompt(episode: EpisodeRecord, budget = 7000): string {
  return [
    `TASK: ${truncate(episode.taskInput, 1000)}`,
    `OUTCOME: ${episode.outcome}${episode.reward !== undefined ? ` (reward ${episode.reward})` : ''}`,
    'TRANSCRIPT:',
    renderTranscript(episode, budget),
    '',
    'Respond with JSON: {"credits": [{"stepIndex": number, "credit": number, "rationale": string}]}.',
    'Include every step index.',
  ].join('\n');
}

/** System prompt for failure root-cause analysis across a failure cluster. */
export const FAILURE_ANALYSIS_SYSTEM = `You analyze a cluster of failed agent episodes and find
shared root causes. Cluster failures by cause, not by surface similarity. For each root cause:
a short label, a description grounded in the transcripts, and a remediation (which may be a
skill candidate: trigger -> procedure). Output STRICT JSON.`;

export interface FailureAnalysisInput {
  taskType: string;
  episodes: EpisodeRecord[];
  /** Pre-computed heuristic clusters (label -> episode ids) from the failure analyzer. */
  heuristicClusters: Array<{ label: string; episodeIds: string[] }>;
  budget?: number;
}

export function buildFailureAnalysisPrompt(input: FailureAnalysisInput): string {
  const budget = input.budget ?? 12_000;
  // Per-episode transcript budget so the whole prompt stays within budget.
  const perEpisode = input.episodes.length > 0 ? Math.floor(budget / input.episodes.length) : budget;
  const parts = input.episodes.map((e, i) => {
    const errorSteps = e.steps.filter((s) => s.verdict === 'error');
    return [
      `--- FAILED EPISODE ${i + 1} (id ${e.id}) ---`,
      truncate(e.taskInput, 500),
      truncate(renderTranscript(e, perEpisode), perEpisode),
      errorSteps.length > 0
        ? `ERROR STEPS: ${errorSteps.map((s) => `#${s.index} ${truncate(s.error ?? s.content, 200)}`).join('; ')}`
        : 'NO EXPLICIT ERROR STEPS (silent failure)',
    ].join('\n');
  });
  return [
    `TASK TYPE: ${input.taskType}`,
    `HEURISTIC PRE-CLUSTERS: ${JSON.stringify(input.heuristicClusters.map((c) => ({ label: c.label, episodes: c.episodeIds })))}`,
    '',
    ...parts,
    '',
    'Respond with JSON: {"clusters": [{"label","description","episodeIds": string[],',
    ' "remediations": string[]}]}. episodeIds must be drawn from the failed episode ids above.',
  ].join('\n');
}

/** Skill∞-style meta-reflection prompt: reflect on the skill library itself. */
export const META_REFLECTION_SYSTEM = `You reflect on an agent's skill library.
Given skill usage statistics, propose: (a) skills to merge (overlapping), (b) skills to deprecate
(low value or harmful), (c) at most one meta-skill that improves HOW skills are generated or
updated (only if you see a systematic defect). Output STRICT JSON.`;

export interface MetaReflectionInput {
  skills: Array<{
    name: string;
    trigger: string;
    retrievals: number;
    successes: number;
    failures: number;
    decayedSuccessRate: number;
    meanRolloutGain: number;
  }>;
  recentFailureLabels: string[];
}

export function buildMetaReflectionPrompt(input: MetaReflectionInput): string {
  return [
    'SKILL USAGE STATS:',
    JSON.stringify(input.skills, null, 0),
    '',
    `RECENT FAILURE ROOT CAUSES: ${input.recentFailureLabels.join('; ') || 'none recorded'}`,
    '',
    'Respond with JSON: {"merge": [{"from": [names], "into": name}],',
    ' "deprecate": [names],',
    ' "metaSkill": null | {"name","description","trigger","procedure","metaOperation":"generate"|"update"|"filter"}}.',
  ].join('\n');
}

/**
 * Shared JSON-extraction helper: pulls the first balanced JSON object/array
 * from model output (models often wrap JSON in prose or code fences).
 */
export function extractJsonBlock(text: string): string | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fence ? fence[1] : text;
  const start = candidate.search(/[{[]/);
  if (start === -1) return null;
  const openChar = candidate[start];
  const closeChar = openChar === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return candidate.slice(start, i + 1);
    }
  }
  return null;
}

/** Parse JSON with a repair pass: strip fences, cut trailing commas. */
export function parseModelJson<T>(text: string): { ok: true; value: T } | { ok: false; error: string } {
  const block = extractJsonBlock(text);
  if (!block) return { ok: false, error: 'no JSON object found in model output' };
  const repaired = block.replace(/,\s*([}\]])/g, '$1');
  try {
    return { ok: true, value: JSON.parse(repaired) as T };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
