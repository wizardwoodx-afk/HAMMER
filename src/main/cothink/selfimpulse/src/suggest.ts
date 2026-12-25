/**
 * Position suggestion: which Home surface and SelfImpulse mode a piece
 * of work should land in. Deterministic rules over capsule content — the
 * user can always override, but the default is reasoned, not random.
 */

import type { SurfaceId } from "@co-think/contracts";
import { mappingFor, type PositionMapping } from "./positions.js";

export interface SuggestionInput {
  /** Open questions mean conversation: they need dialogue, not a dashboard. */
  readonly openQuestions?: readonly string[];
  /** Artifacts mean activity: receipts and outputs to inspect. */
  readonly artifactCount?: number;
  /** A pending plan means plan: the reviewer needs the step inspector. */
  readonly awaitingPlanApproval?: boolean;
  /** A blocked or failed run means activity: recovery lives there. */
  readonly runBlocked?: boolean;
  /** A completed run with no open questions is done work → home summary. */
  readonly runCompleted?: boolean;
  /** Explicit user choice always wins when provided. */
  readonly requestedSurface?: SurfaceId | null;
}

export interface PositionSuggestion {
  readonly surface: SurfaceId;
  readonly mapping: PositionMapping;
  readonly reason: string;
  readonly overridden: boolean;
}

/* ------------------------------------------------------------------ *
 * Scored suggestions (ranked candidates)
 *
 * `suggestPosition` stays the authoritative first-match rule - every
 * existing caller and test keeps its exact behavior. The scored functions
 * below expose the same precedence as a ranking, so a reviewer can see not
 * just where work should land but which surface came second and why.
 * ------------------------------------------------------------------ */

export interface CandidateScore {
  readonly surface: SurfaceId;
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface ScoredSuggestion extends PositionSuggestion {
  readonly score: number;
  readonly confidence: number;
  readonly candidates: readonly CandidateScore[];
}

/** Signals and the surfaces they argue for, with a weight per surface. */
interface Signal {
  readonly applies: (input: SuggestionInput) => boolean;
  readonly surface: SurfaceId;
  readonly weight: number;
  readonly reason: string;
}

const SIGNALS: readonly Signal[] = [
  {
    applies: (input) => input.runBlocked === true,
    surface: "activity",
    weight: 100,
    reason: "the run is blocked or failed — recovery cards and receipts live here",
  },
  {
    applies: (input) => input.awaitingPlanApproval === true,
    surface: "plan",
    weight: 90,
    reason: "a plan is waiting for your review — approve the exact revision there",
  },
  {
    applies: (input) => (input.openQuestions?.length ?? 0) > 0,
    surface: "conversation",
    weight: 80,
    reason: "open questions need answers before this can move",
  },
  {
    applies: (input) => (input.artifactCount ?? 0) > 0,
    surface: "activity",
    weight: 70,
    reason: "the work produced artifacts worth inspecting",
  },
  {
    applies: (input) => input.runCompleted === true,
    surface: "home",
    weight: 60,
    reason: "the run finished cleanly — the summary belongs on Home",
  },
];

/** Every surface's score for a given input, highest first. */
export function scoreCandidates(input: SuggestionInput): readonly CandidateScore[] {
  const totals = new Map<SurfaceId, { score: number; reasons: string[] }>();
  for (const signal of SIGNALS) {
    if (!signal.applies(input)) continue;
    const current = totals.get(signal.surface) ?? { score: 0, reasons: [] };
    current.score += signal.weight;
    current.reasons.push(signal.reason);
    totals.set(signal.surface, current);
  }
  // An explicit user choice overrides all scoring, exactly as suggestPosition.
  if (input.requestedSurface !== undefined && input.requestedSurface !== null) {
    const chosen = input.requestedSurface;
    const current = totals.get(chosen) ?? { score: 0, reasons: [] };
    current.score += 1000;
    current.reasons.unshift("you chose this surface");
    totals.set(chosen, current);
  }
  // Every surface is a candidate; conversation is the neutral default.
  const rows: CandidateScore[] = [];
  for (const surface of SURFACE_ORDER) {
    const found = totals.get(surface);
    rows.push({
      surface,
      score: found?.score ?? (surface === "conversation" ? 10 : 0),
      reasons: found?.reasons ?? (surface === "conversation" ? ["no stronger signal — continue where the work started"] : []),
    });
  }
  return rows.sort((a, b) => b.score - a.score || SURFACE_ORDER.indexOf(a.surface) - SURFACE_ORDER.indexOf(b.surface));
}

/** The surface order used for stable tie-breaking and candidate listing. */
const SURFACE_ORDER: readonly SurfaceId[] = ["home", "conversation", "plan", "activity", "controls"];

/**
 * Ranked suggestions with confidence. The top candidate always matches
 * `suggestPosition`, so the two APIs cannot disagree about where work goes.
 */
export function suggestPositions(input: SuggestionInput, limit = SURFACE_ORDER.length): readonly ScoredSuggestion[] {
  const candidates = scoreCandidates(input);
  const top = suggestPosition(input);
  const max = candidates[0]?.score ?? 0;
  const total = candidates.reduce((sum, candidate) => sum + candidate.score, 0);
  return candidates.slice(0, Math.max(1, limit)).map((candidate, index) => {
    const share = total > 0 ? candidate.score / total : 0;
    return {
      surface: candidate.surface,
      mapping: mappingFor(candidate.surface),
      reason: candidate.reasons[0] ?? "no stronger signal",
      overridden: top.overridden && index === 0,
      score: candidate.score,
      confidence: index === 0 && max > 0 ? Math.min(1, share) : Math.min(1, share),
      candidates,
    };
  });
}

/** The single best surface with its confidence, or null when nothing scores. */
export function bestSuggestion(input: SuggestionInput): ScoredSuggestion | null {
  return suggestPositions(input, 1)[0] ?? null;
}

export function suggestPosition(input: SuggestionInput): PositionSuggestion {
  if (input.requestedSurface !== undefined && input.requestedSurface !== null) {
    return {
      surface: input.requestedSurface,
      mapping: mappingFor(input.requestedSurface),
      reason: "you chose this surface",
      overridden: true,
    };
  }
  if (input.runBlocked === true) {
    return {
      surface: "activity",
      mapping: mappingFor("activity"),
      reason: "the run is blocked or failed — recovery cards and receipts live here",
      overridden: false,
    };
  }
  if (input.awaitingPlanApproval === true) {
    return {
      surface: "plan",
      mapping: mappingFor("plan"),
      reason: "a plan is waiting for your review — approve the exact revision there",
      overridden: false,
    };
  }
  if ((input.openQuestions?.length ?? 0) > 0) {
    return {
      surface: "conversation",
      mapping: mappingFor("conversation"),
      reason: "open questions need answers before this can move",
      overridden: false,
    };
  }
  if ((input.artifactCount ?? 0) > 0) {
    return {
      surface: "activity",
      mapping: mappingFor("activity"),
      reason: "the work produced artifacts worth inspecting",
      overridden: false,
    };
  }
  if (input.runCompleted === true) {
    return {
      surface: "home",
      mapping: mappingFor("home"),
      reason: "the run finished cleanly — the summary belongs on Home",
      overridden: false,
    };
  }
  return {
    surface: "conversation",
    mapping: mappingFor("conversation"),
    reason: "no stronger signal — continue where the work started",
    overridden: false,
  };
}
