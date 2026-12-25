// orchestrator/reflection.ts — outcome learning and scoring for missions.

/**
 * Every completed unit of work feeds back into the mission. A reflection
 * records the outcome, lessons and adjustments; corrective outcomes amend the
 * mission context so later work plans against the correction. Distillation
 * condenses the whole log into a short standing brief, degrading to recent
 * summaries when no completion layer is available.
 */

import type { ModelRole, ReflectionOutcome } from '../shared/domainConstants';
import {
  domainError,
  err,
  ok,
  type OrchestratorDeps,
  type ReflectionRecord,
  type Result,
} from './types';

/** Hard cap on the amended mission context. */
const CONTEXT_BRIEF_CAP = 4_000;
/** Reflections considered by one distillation pass. */
const DISTILL_MAX = 50;
/** Outcome base scores before confidence and evidence bonuses. */
const OUTCOME_BASE: Readonly<Record<ReflectionOutcome, number>> = {
  progress: 55,
  setback: 35,
  milestone: 75,
  completion: 90,
  course_correction: 60,
};
/** Run statuses that count as setbacks. */
const SETBACK_STATUSES: ReadonlySet<string> = new Set(['failed', 'aborted']);

/** Numeric score with its qualitative band. */
export interface OutcomeScore {
  readonly score: number;
  readonly band: 'poor' | 'fair' | 'good' | 'strong';
}

/**
 * Score a reflection outcome on a 0-100 scale.
 *
 * The base reflects the outcome kind; confidence contributes up to 20 points
 * and up to four lessons and four adjustments contribute two points each. The
 * result is clamped so malformed confidence can never escape the range.
 *
 * @param outcome - the recorded outcome.
 * @param confidence - confidence in [0, 1].
 * @param lessons - extracted lessons.
 * @param adjustments - proposed adjustments.
 * @returns the bounded score and its band.
 */
export function scoreOutcome(
  outcome: ReflectionOutcome,
  confidence: number,
  lessons: ReadonlyArray<string>,
  adjustments: ReadonlyArray<string>,
): OutcomeScore {
  const safeConfidence = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0;
  const raw = (OUTCOME_BASE[outcome] ?? 50)
    + safeConfidence * 20
    + Math.min(lessons.length, 4) * 2
    + Math.min(adjustments.length, 4) * 2;
  const score = Math.round(Math.min(100, Math.max(0, raw)) * 10) / 10;
  const band = score >= 80 ? 'strong' : score >= 60 ? 'good' : score >= 40 ? 'fair' : 'poor';
  return { score, band };
}

function capBrief(text: string): string {
  if (text.length <= CONTEXT_BRIEF_CAP) return text;
  return `…${text.slice(text.length - (CONTEXT_BRIEF_CAP - 1))}`;
}

function firstSentences(text: string, count: number): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .slice(0, count)
    .map((s) => s.slice(0, 400));
}

/** Input for writing one reflection. */
export interface ReflectionWriteInput {
  readonly missionId: string;
  readonly runId?: string | null;
  readonly outcome: ReflectionOutcome;
  readonly summary?: string;
  readonly lessons?: ReadonlyArray<string>;
  readonly adjustments?: ReadonlyArray<string>;
  readonly confidence?: number;
}

/** Input for the completion hook. */
export interface RunFinishedInput {
  readonly missionId: string;
  readonly runId: string;
  readonly status: string;
  readonly summary: string;
}

/**
 * Build the reflection API bound to a store and optional completion layer.
 *
 * @param deps - injected host ports.
 * @returns write, list, distill, score and completion-hook operations.
 */
export function createReflectionApi(deps: OrchestratorDeps) {
  const { store } = deps;

  /** Persist a reflection and amend the mission context when corrective. */
  const write = async (input: ReflectionWriteInput): Promise<Result<ReflectionRecord>> => {
      if (typeof input.missionId !== 'string' || input.missionId.length === 0) {
        return err(domainError('INVALID_INPUT', 'Reflection requires a missionId.', { details: { field: 'missionId' } }));
      }
      if (!(Object.keys(OUTCOME_BASE) as ReadonlyArray<string>).includes(input.outcome)) {
        return err(domainError('INVALID_INPUT', 'Unknown reflection outcome.', { details: { field: 'outcome' } }));
      }
      const mission = await store.getMission(input.missionId);
      if (mission === null) {
        return err(domainError('MISSION_NOT_FOUND', `Mission '${input.missionId}' was not found.`, { details: { missionId: input.missionId } }));
      }
      const confidence = input.confidence ?? 0.5;
      const lessons = input.lessons ?? [];
      const adjustments = input.adjustments ?? [];
      const created = await store.createReflection({
        id: deps.newId('reflect'),
        missionId: input.missionId,
        runId: input.runId ?? null,
        outcome: input.outcome,
        lessons: [...lessons],
        adjustments: [...adjustments],
        confidence,
        summary: input.summary ?? '',
        createdAt: deps.clock(),
      });

      const corrective = input.outcome === 'course_correction' || input.outcome === 'setback';
      const amendment = corrective ? adjustments.find((a) => a.length > 0) : undefined;
      if (amendment !== undefined) {
        await store.updateMission(input.missionId, {
          contextBrief: capBrief(`${mission.contextBrief}\n[${deps.clock()}] Adjustment: ${amendment}`),
        });
      }
      return ok(created);
  };

  return {
    scoreOutcome,
    write,

    /** List a mission's reflections, newest first, capped. */
    async list(missionId: string, limit?: number): Promise<Result<ReadonlyArray<ReflectionRecord>>> {
      const mission = await store.getMission(missionId);
      if (mission === null) {
        return err(domainError('MISSION_NOT_FOUND', `Mission '${missionId}' was not found.`, { details: { missionId } }));
      }
      const cap = limit !== undefined && Number.isFinite(limit) ? Math.min(Math.max(1, Math.floor(limit)), 200) : 50;
      const rows = (await store.listReflections(missionId))
        .slice()
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, cap);
      return ok(rows);
    },

    /** Distill the log into a short standing guidance brief. */
    async distill(missionId: string): Promise<Result<{ guidance: string }>> {
      const mission = await store.getMission(missionId);
      if (mission === null) {
        return err(domainError('MISSION_NOT_FOUND', `Mission '${missionId}' was not found.`, { details: { missionId } }));
      }
      const rows = (await store.listReflections(missionId))
        .slice()
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .slice(0, DISTILL_MAX);
      if (rows.length === 0) {
        return ok({ guidance: 'No reflections recorded yet — this mission has no standing guidance.' });
      }

      const evidence = rows.map((row) => {
        const scored = scoreOutcome(row.outcome, row.confidence, row.lessons, row.adjustments);
        return [
          `- [${row.createdAt}] ${row.outcome} (score ${scored.score}, confidence ${row.confidence.toFixed(2)})`,
          row.summary.length > 0 ? `  summary: ${row.summary.slice(0, 500)}` : '',
          row.lessons.length > 0 ? `  lessons: ${row.lessons.join('; ').slice(0, 400)}` : '',
          row.adjustments.length > 0 ? `  adjustments: ${row.adjustments.join('; ').slice(0, 400)}` : '',
        ].filter((line) => line.length > 0).join('\n');
      }).join('\n');

      const llm = deps.llm;
      if (llm === undefined) {
        return ok({ guidance: fallbackGuidance(rows) });
      }
      const distilled = await llm.complete({
        messages: [
          {
            role: 'system',
            content:
              'Distill the reflection log into five plain sentences of standing guidance for future work: ' +
              'what works, what fails, what to avoid, what to double-check, and the next focus. No lists or markup.',
          },
          {
            role: 'user',
            content: `MISSION: ${mission.title}\nOBJECTIVE: ${mission.objective.slice(0, 600)}\n\nLOG:\n${evidence}\n\nProduce the guidance brief.`,
          },
        ],
        role: 'synthesizer' as ModelRole,
        maxTokens: 500,
        temperature: 0.3,
      });
      if (distilled.ok && distilled.value.content.trim().length > 0) {
        return ok({ guidance: distilled.value.content.trim().slice(0, 2_000) });
      }
      return ok({ guidance: fallbackGuidance(rows) });
    },

    /** Auto-record one reflection for a finished unit of work, idempotently. */
    async onRunFinished(input: RunFinishedInput): Promise<Result<{ wroteReflection: boolean }>> {
      if (typeof input.missionId !== 'string' || input.missionId.length === 0) {
        return err(domainError('INVALID_INPUT', 'onRunFinished requires a missionId.', { details: { field: 'missionId' } }));
      }
      if (typeof input.runId !== 'string' || input.runId.length === 0) {
        return err(domainError('INVALID_INPUT', 'onRunFinished requires a runId.', { details: { field: 'runId' } }));
      }
      const mission = await store.getMission(input.missionId);
      if (mission === null) {
        return err(domainError('MISSION_NOT_FOUND', `Mission '${input.missionId}' was not found.`, { details: { missionId: input.missionId } }));
      }
      const existing = await store.listReflections(input.missionId);
      if (existing.some((r) => r.runId === input.runId)) return ok({ wroteReflection: false });

      const outcome: ReflectionOutcome = SETBACK_STATUSES.has(input.status) ? 'setback' : 'progress';
      const summary = (typeof input.summary === 'string' ? input.summary : '').slice(0, 4_000);
      const lessons = firstSentences(summary, 2);
      const written = await write({
        missionId: input.missionId,
        runId: input.runId,
        outcome,
        summary: summary.length > 0 ? summary : `Unit finished with status ${input.status}.`,
        ...(lessons.length > 0 ? { lessons } : {}),
        confidence: 0.6,
      });
      if (!written.ok) return err(written.error);
      return ok({ wroteReflection: true });
    },
  };
}

/** Degraded guidance: the freshest summaries, plainly marked as unrefined. */
function fallbackGuidance(rows: ReadonlyArray<ReflectionRecord>): string {
  const recent = rows.slice(-3).map((r) => r.summary).filter((s) => s.length > 0);
  return recent.length > 0
    ? `Unrefined recent reflections (no completion layer available):\n${recent.join('\n---\n')}`
    : 'No summary content available to distill.';
}
