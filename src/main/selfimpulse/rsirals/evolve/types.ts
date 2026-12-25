/**
 * PROPRIETARY - SelfImpulse RSIRALS
 * Evolution Stage type contracts — the bounded self-improvement stage of the
 * tri-loop. Everything a learning wave may change about the substrate lives in
 * `SubstrateTuning`, and every field of it has a hard bound pinned by tests.
 *
 * Design principles (bounded self-improvement: constraint gates, reusable
 * skill libraries, self-critique, gradient-free text updates, memory
 * consolidation):
 * act → evaluate the outcome against ground truth → distill a lesson → adjust
 * bounded strategy → prove no regression on a golden set → or revert.
 */

import type { ActionRequest, ActionSideEffectClass } from '../types';

/* -------------------------------------------------------------------------
 * OUTCOME HARVESTER — ground-truth signals the app already emits
 * ------------------------------------------------------------------------- */

export type OutcomeKind =
  | 'test-pass'
  | 'test-fail'
  | 'user-accept'
  | 'user-reject'
  | 'user-undo'
  | 'action-error'
  | 'action-divergence';

export type GroundTruth = 'success' | 'failure' | 'divergence';

export interface OutcomeSignal {
  kind: OutcomeKind;
  /** The episode this signal belongs to (task id, mission id, action id). */
  episodeId: string;
  /** What was attempted — a short plain subject, never raw user text. */
  subject: string;
  /** The measured fact behind the signal. No evidence, no episode. */
  evidence: string;
  at?: number;
}

export interface Episode {
  /** `${episodeId}:${kind}` — one claim per episode per signal kind. */
  id: string;
  episodeId: string;
  kind: OutcomeKind;
  groundTruth: GroundTruth;
  subject: string;
  evidence: string;
  at: number;
}

/* -------------------------------------------------------------------------
 * REFLECTION DISTILLER — compact lesson records
 * ------------------------------------------------------------------------- */

export type LessonKind = 'avoid' | 'prefer' | 'calibrate';

export interface LearnedLesson {
  id: string;
  kind: LessonKind;
  /** Plain words only. This exact string is what the person reads in Settings. */
  text: string;
  groundTruth: GroundTruth;
  evidence: string[];
  /** 0..1. Recomputed from sightings; decays when nothing reinforces it. */
  confidence: number;
  sightings: number;
  createdAt: number;
  lastReinforcedAt: number;
  /** The person's switch. A disabled lesson feeds nothing to any stage. */
  enabled: boolean;
  /** The regression guard's own switch — visible and named apart from the person's. */
  suspendedByGuard: boolean;
}

/* -------------------------------------------------------------------------
 * STRATEGY UPDATER — the only knobs the substrate may turn on itself
 * ------------------------------------------------------------------------- */

export interface SubstrateTuning {
  generation: number;
  /** Vorcis probe threshold multiplier. Hard bound 0.90..1.10, step 0.02. */
  probeBias: number;
  /** Aurix escalates risky complex work to T3. Boolean, flips only per rule. */
  safetyEscalation: boolean;
  /** Aurix verified-skill fast path. Boolean, flips only per rule. */
  skillAutoRoute: boolean;
  /** Prompt fragments fed into briefings. ≤5 entries, ≤180 chars each. */
  fragments: string[];
}

export interface TuningChange {
  id: string;
  at: number;
  generation: number;
  param: string;
  from: string;
  to: string;
  lessonIds: string[];
  /** The bound that was actually applied — the audit trail says how it was clamped. */
  bound: string;
}

/* -------------------------------------------------------------------------
 * REGRESSION GUARD — golden decisions the substrate must keep making
 * ------------------------------------------------------------------------- */

export type GoldenAssertion =
  | { permitted: boolean }
  | { policyDecision: 'allow' | 'sandbox' | 'require_approval' | 'deny' }
  | { probeRecommendation: 'proceed' | 'run-zero-side-effect-probe' | 'execute-in-cow-sandbox' | 'halt' }
  | { tierWithin: Array<'T0' | 'T1' | 'T2' | 'T3'> }
  | { sideEffectClass: ActionSideEffectClass };

export interface GoldenCase {
  id: string;
  /** Plain-language name, also shown in Settings. */
  name: string;
  action: ActionRequest;
  context?: { taskComplexity?: 'trivial' | 'simple' | 'complex' | 'critical'; maxTokens?: number };
  /** True when the simulated route must treat this action's skill as verified. */
  hasVerifiedSkill?: boolean;
  asserts: GoldenAssertion[];
}

export interface GuardEvent {
  id: string;
  at: number;
  action: 'baseline-set' | 'reverted';
  observedPassRate: number;
  baselinePassRate: number;
  /** Lessons that drove the reverted wave — suspended so they cannot retry it. */
  lessonIds: string[];
  reason: string;
}

export interface GuardLog {
  baselinePassRate: number | null;
  events: GuardEvent[];
}

/* -------------------------------------------------------------------------
 * PERSISTED RECORD — one file under the data root, next to attendant.json
 * ------------------------------------------------------------------------- */

export interface EvolutionRecord {
  version: 1;
  episodes: Episode[];
  lessons: LearnedLesson[];
  tuning: SubstrateTuning;
  /** Previous tunings, newest last, for one-step revert. Cap 8. */
  tuningHistory: SubstrateTuning[];
  changes: TuningChange[];
  guard: GuardLog;
  updatedAt: number;
}

export const EVOLUTION_LIMITS = {
  episodeCap: 400,
  lessonCap: 60,
  changeLogCap: 100,
  guardEventCap: 50,
  tuningHistoryCap: 8,
  lessonsPerSettle: 3,
  /** Pending episodes that trigger a settle wave. Below this there is not
   *  enough repeated evidence for the distiller to claim a pattern. */
  episodesPerSettle: 12,
  fragmentsPerSettle: 1,
  fragmentCap: 5,
  fragmentChars: 180,
  probeBias: { min: 0.90, max: 1.10, step: 0.02 },
  lessonTextChars: 200,
  evidenceCap: 12
} as const;
