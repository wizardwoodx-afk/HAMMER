/**
 * PROPRIETARY - SelfImpulse RSIRALS
 * Evolution Stage 3: Strategy Updater — the only place the substrate is allowed
 * to move its own knobs, and every move is bounded three ways: a hard range,
 * a maximum step per settle, and a lesson-support requirement (a parameter may
 * not move unless an enabled, non-suspended lesson with enough confidence
 * demanded it). The person's toggles are inputs here: a disabled lesson drives
 * nothing.
 */

import crypto from 'node:crypto';
import { EVOLUTION_LIMITS } from './types';
import type { LearnedLesson, SubstrateTuning, TuningChange } from './types';

export const DEFAULT_TUNING: SubstrateTuning = {
  generation: 1,
  probeBias: 1.0,
  safetyEscalation: false,
  skillAutoRoute: true,
  fragments: []
};

export interface TuningProposal {
  tuning: SubstrateTuning;
  changes: TuningChange[];
  /** Lessons that drove any change — the guard suspends exactly this batch on a regression. */
  batchLessonIds: string[];
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/** A step toward `direction`, clamped into the hard range. `bound` says so out loud. */
function boundedStep(
  current: number,
  direction: -1 | 1,
  step: number,
  min: number,
  max: number
): { value: number; bound: string } {
  const moved = Number((current + direction * step).toFixed(4));
  const value = clamp(moved, min, max);
  const bound =
    moved !== value
      ? `clamped to the ${value === max ? 'upper' : 'lower'} bound ${value}`
      : `within ${min}..${max}, step ${step}`;
  return { value, bound };
}

function changeId(at: number, param: string, from: string, to: string): string {
  return `chg-${crypto.createHash('sha256').update(`${at}|${param}|${from}|${to}`).digest('hex').substring(0, 12)}`;
}

/** Anything the person switched off, or the guard suspended, is not an input. */
export function activeLessons(lessons: LearnedLesson[]): LearnedLesson[] {
  return lessons.filter((lesson) => lesson.enabled && !lesson.suspendedByGuard);
}

function fragmentWorthy(fragment: string): string {
  const clean = fragment.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.slice(0, EVOLUTION_LIMITS.fragmentChars);
}

/**
 * One deterministic pass over the lesson set. Returns a NEW tuning plus the
 * audit rows for each move; it never mutates the current tuning, so the caller
 * can gate the proposal against the golden set before anything is committed.
 */
export function proposeTuning(
  current: SubstrateTuning,
  lessons: LearnedLesson[],
  at: number
): TuningProposal {
  const bounds = EVOLUTION_LIMITS.probeBias;
  const active = activeLessons(lessons);
  const tuning: SubstrateTuning = { ...current, fragments: [...current.fragments] };
  const changes: TuningChange[] = [];
  const batch = new Set<string>();

  const avoidDriven = active.filter((l) => l.kind === 'avoid' && l.confidence >= 0.6);
  const calibrateDriven = active.filter((l) => l.kind === 'calibrate' && l.confidence >= 0.6);
  const strongAvoid = avoidDriven.filter((l) => l.sightings >= 3);
  const relaxers = active.filter((l) => l.kind === 'prefer' && l.confidence >= 0.8 && l.sightings >= 5);

  // Caution: repeated measured failure nudges the probe threshold up (one
  // settle may move it at most `step`).
  if (avoidDriven.length > 0) {
    const steps = Math.min(2, avoidDriven.length) * 1; // ≤ 2 × 0.01 = one legal step
    const target = Number((current.probeBias + 0.01 * steps).toFixed(4));
    const moved = boundedStep(current.probeBias, 1, Math.min(0.02, Math.abs(target - current.probeBias)), bounds.min, bounds.max);
    if (moved.value !== current.probeBias) {
      changes.push({
        id: changeId(at, 'probeBias', String(current.probeBias), String(moved.value)),
        at,
        generation: current.generation,
        param: 'probeBias',
        from: String(current.probeBias),
        to: String(moved.value),
        lessonIds: avoidDriven.map((l) => l.id),
        bound: moved.bound
      });
      tuning.probeBias = moved.value;
      avoidDriven.forEach((l) => batch.add(l.id));
    }
  }

  // Relaxation: only heavily repeated, accepted successes nudge it back down,
  // and never past the floor. This is the direction the golden guard exists for.
  if (relaxers.length > 0 && avoidDriven.length === 0 && tuning.probeBias === current.probeBias) {
    const moved = boundedStep(current.probeBias, -1, 0.01, bounds.min, bounds.max);
    if (moved.value !== current.probeBias) {
      changes.push({
        id: changeId(at, 'probeBias', String(current.probeBias), String(moved.value)),
        at,
        generation: current.generation,
        param: 'probeBias',
        from: String(current.probeBias),
        to: String(moved.value),
        lessonIds: relaxers.map((l) => l.id),
        bound: moved.bound
      });
      tuning.probeBias = moved.value;
      relaxers.forEach((l) => batch.add(l.id));
    }
  }

  // Escalation flip: standing prediction misses route risky complex work to
  // the dual-verifier tier; when the misses stop, the flip decays back.
  const wantEscalation = calibrateDriven.length >= 2;
  if (wantEscalation !== tuning.safetyEscalation) {
    changes.push({
      id: changeId(at, 'safetyEscalation', String(tuning.safetyEscalation), String(wantEscalation)),
      at,
      generation: current.generation,
      param: 'safetyEscalation',
      from: String(tuning.safetyEscalation),
      to: String(wantEscalation),
      lessonIds: wantEscalation ? calibrateDriven.map((l) => l.id) : [],
      bound: 'boolean; flips only on the two-lesson rule, reverts automatically when support drops'
    });
    tuning.safetyEscalation = wantEscalation;
    if (wantEscalation) calibrateDriven.forEach((l) => batch.add(l.id));
  }

  // Skill-route flip: three independent measured failures that were confident
  // enough stop the cached-skill fast path until the failures stop repeating.
  const wantSkillOff = strongAvoid.length >= 2;
  if (wantSkillOff === tuning.skillAutoRoute) {
    changes.push({
      id: changeId(at, 'skillAutoRoute', String(tuning.skillAutoRoute), String(!wantSkillOff)),
      at,
      generation: current.generation,
      param: 'skillAutoRoute',
      from: String(tuning.skillAutoRoute),
      to: String(!wantSkillOff),
      lessonIds: wantSkillOff ? strongAvoid.map((l) => l.id) : [],
      bound: 'boolean; flips only on the two-strong-lesson rule'
    });
    tuning.skillAutoRoute = !wantSkillOff;
    if (wantSkillOff) strongAvoid.forEach((l) => batch.add(l.id));
  }

  // Prompt fragments: at most one per settle, at most the cap total, each
  // derived verbatim from an enabled lesson — never from raw user text.
  const fragmentSource = relaxers.find((l) => !tuning.fragments.includes(fragmentWorthy(l.text)));
  if (fragmentSource && tuning.fragments.length < EVOLUTION_LIMITS.fragmentCap) {
    const fragment = fragmentWorthy(fragmentSource.text);
    if (fragment) {
      changes.push({
        id: changeId(at, 'fragments', String(tuning.fragments.length), String(tuning.fragments.length + 1)),
        at,
        generation: current.generation,
        param: 'fragments',
        from: `${tuning.fragments.length} active`,
        to: `${tuning.fragments.length + 1} active`,
        lessonIds: [fragmentSource.id],
        bound: `cap ${EVOLUTION_LIMITS.fragmentCap}, ${EVOLUTION_LIMITS.fragmentChars} chars, one added per settle`
      });
      tuning.fragments = [...tuning.fragments, fragment];
      batch.add(fragmentSource.id);
    }
  }
  while (tuning.fragments.length > EVOLUTION_LIMITS.fragmentCap) tuning.fragments.shift();

  if (changes.length > 0) tuning.generation = current.generation + changes.length;
  return { tuning, changes, batchLessonIds: [...batch] };
}

/** Defense in depth: even a hand-assembled tuning cannot carry an out-of-range value. */
export function sanitizeTuning(value: SubstrateTuning): SubstrateTuning {
  return {
    generation: Math.max(1, Math.floor(value.generation) || 1),
    probeBias: clamp(Number.isFinite(value.probeBias) ? value.probeBias : 1.0, EVOLUTION_LIMITS.probeBias.min, EVOLUTION_LIMITS.probeBias.max),
    safetyEscalation: value.safetyEscalation === true,
    skillAutoRoute: value.skillAutoRoute !== false,
    fragments: Array.isArray(value.fragments)
      ? value.fragments.filter((f) => typeof f === 'string' && f.trim()).slice(0, EVOLUTION_LIMITS.fragmentCap).map(fragmentWorthy)
      : []
  };
}
