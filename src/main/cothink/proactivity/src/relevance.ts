/**
 * Signal normalization and deterministic relevance.
 *
 * The rule this module enforces: nothing reaches a model, and nothing reaches
 * the attention inbox, until it has provenance, a live consent scope, and a
 * deterministic relevance decision. Relevance is intentionally boring code —
 * priorities, deadlines, freshness, source trust, keyword overlap, repetition.
 */

import type {
  AttentionPolicy,
  Goal,
  Opportunity,
  WorkspaceProvenance,
} from "@co-think/contracts";

export type SignalKind =
  | "file-changed"
  | "deadline-approaching"
  | "task-status"
  | "calendar-reminder"
  | "goal-stale"
  | "commitment-due"
  | "schedule";

export interface WorkspaceSignal {
  readonly id: string;
  readonly kind: SignalKind;
  readonly at: string;
  readonly title: string;
  readonly summary: string;
  readonly goalId: string | null;
  readonly provenance: WorkspaceProvenance;
  readonly eventIds: readonly string[];
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
  /** Consent scope that admitted this signal, e.g. "grants:folder-1". */
  readonly consentScope: string;
  /** Stable key used to collapse repeated notifications about one thing. */
  readonly dedupeKey: string;
}

export interface NormalizeOptions {
  readonly now: string;
  readonly allowedScopes: readonly string[];
  /** Reject signals older than this before any scoring. */
  readonly maxAgeMinutes?: number;
}

const KIND_WEIGHT: Readonly<Record<SignalKind, number>> = {
  "deadline-approaching": 1,
  "commitment-due": 0.95,
  "calendar-reminder": 0.9,
  "task-status": 0.8,
  "file-changed": 0.65,
  "goal-stale": 0.6,
  schedule: 0.5,
};

const TRUST_WEIGHT: Readonly<Record<string, number>> = {
  "user-stated": 1,
  verified: 0.95,
  inferred: 0.75,
  untrusted: 0.3,
};

export function normalizeSignals(raw: readonly WorkspaceSignal[], options: NormalizeOptions): readonly WorkspaceSignal[] {
  const nowMs = Date.parse(options.now);
  const maxAge = (options.maxAgeMinutes ?? 7 * 24 * 60) * 60_000;
  const seen = new Set<string>();
  const accepted: WorkspaceSignal[] = [];
  for (const signal of raw) {
    if (signal.title.trim().length === 0 || signal.summary.trim().length === 0) {
      continue;
    }
    if (!options.allowedScopes.includes(signal.consentScope)) {
      continue;
    }
    if (signal.provenance.id.trim().length === 0) {
      continue;
    }
    const at = Date.parse(signal.at);
    if (!Number.isFinite(at) || at > nowMs + 60_000 || nowMs - at > maxAge) {
      continue;
    }
    const key = `${signal.dedupeKey}:${signal.goalId ?? "-"}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    accepted.push(signal);
  }
  return accepted;
}

/** Explicit goal wins; otherwise keyword overlap with goal text. */
export function matchGoal(signal: WorkspaceSignal, goals: readonly Goal[]): Goal | null {
  const explicit = signal.goalId === null ? null : goals.find((goal) => goal.id === signal.goalId) ?? null;
  if (explicit !== null) {
    return explicit.status === "active" ? explicit : null;
  }
  const words = tokenize(`${signal.title} ${signal.summary}`);
  if (words.length === 0) {
    return null;
  }
  let best: Goal | null = null;
  let bestScore = 0;
  for (const goal of goals) {
    if (goal.status !== "active") {
      continue;
    }
    const goalWords = new Set(tokenize(`${goal.title} ${goal.description} ${goal.tags.join(" ")}`));
    let overlap = 0;
    for (const word of words) {
      if (goalWords.has(word)) {
        overlap += 1;
      }
    }
    const score = overlap / Math.max(4, Math.min(words.length, goalWords.size));
    if (score > bestScore) {
      bestScore = score;
      best = goal;
    }
  }
  return bestScore >= 0.2 ? best : null;
}

export function tokenize(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => word.trim())
    .filter((word) => word.length >= 4)
    .slice(0, 80);
}

export interface ScoreContext {
  readonly signal: WorkspaceSignal;
  readonly goal: Goal;
  readonly now: string;
  readonly policy: AttentionPolicy;
  readonly feedback: readonly { readonly kind: string; readonly weight: number }[];
}

/**
 * Deterministic 0..1 score. Every factor is inspectable; the tuple is
 * returned alongside the score so the Activity surface can explain it.
 */
export function scoreSignal(context: ScoreContext): { score: number; factors: Readonly<Record<string, number>> } {
  const nowMs = Date.parse(context.now);
  const signalMs = Date.parse(context.signal.at);
  const ageHours = Math.max(0, (nowMs - signalMs) / 3_600_000);
  const freshness = Math.max(0.1, 1 - Math.min(1, ageHours / 168));
  const priority = 0.5 + context.goal.priority / 10;
  const deadline = deadlinePressure(context.goal.deadline, nowMs);
  const kind = KIND_WEIGHT[context.signal.kind];
  const trust = TRUST_WEIGHT[context.signal.provenance.kind === "user" ? "user-stated" : "verified"] ?? 0.8;
  const repetition = repetitionPenalty(context.feedback);
  const raw =
    priority * 0.3 +
    deadline * 0.2 +
    freshness * 0.18 +
    kind * 0.17 +
    trust * 0.1 +
    context.goal.progress / 100 * 0.05;
  const score = clamp01(raw * repetition);
  return {
    score,
    factors: {
      priority: round(priority),
      deadline: round(deadline),
      freshness: round(freshness),
      kind: round(kind),
      trust: round(trust),
      repetition: round(repetition),
    },
  };
}

export function repetitionPenalty(feedback: readonly { readonly kind: string; readonly weight: number }[]): number {
  let penalty = 0;
  for (const entry of feedback) {
    if (entry.kind === "dismissed") {
      penalty += 0.15 * entry.weight;
    } else if (entry.kind === "snoozed") {
      penalty += 0.05 * entry.weight;
    } else if (entry.kind === "accepted") {
      penalty -= 0.1 * entry.weight;
    }
  }
  return Math.max(0.35, Math.min(1.15, 1 - penalty));
}

export function deadlinePressure(deadline: string | null, nowMs: number): number {
  if (deadline === null) {
    return 0.35;
  }
  const due = Date.parse(deadline);
  if (!Number.isFinite(due)) {
    return 0.35;
  }
  const days = (due - nowMs) / 86_400_000;
  if (days < 0) {
    return 1;
  }
  if (days <= 1) {
    return 0.95;
  }
  if (days <= 3) {
    return 0.85;
  }
  if (days <= 7) {
    return 0.7;
  }
  if (days <= 30) {
    return 0.5;
  }
  return 0.35;
}

export function opportunityExpiry(now: string, days = 7): string {
  return new Date(Date.parse(now) + days * 86_400_000).toISOString();
}

/** Compose the deterministic fallback proposal for one signal/goal pair. */
export function proposeFromSignal(signal: WorkspaceSignal, goal: Goal, score: number, now: string): Opportunity {
  return {
    id: `opp-${stableToken(`${signal.dedupeKey}:${goal.id}`)}`,
    goalId: goal.id,
    title: signal.title.slice(0, 300),
    summary: signal.summary.slice(0, 4000),
    nextStep:
      signal.kind === "deadline-approaching"
        ? `Block 25 minutes for ${goal.title} and close the nearest open item.`
        : signal.kind === "commitment-due"
          ? `Complete or renegotiate the commitment: ${signal.title}.`
          : `Open the source and decide the smallest next action toward ${goal.title}.`,
    expectedBenefit: `Keeps "${goal.title}" moving while the source is still current.`,
    missingInformation: signal.kind === "file-changed" ? ["Whether the change affects the accepted plan"] : [],
    sourceRefs: [signal.provenance],
    sourceEventIds: [...signal.eventIds],
    score,
    confidence: Math.min(0.95, 0.45 + score / 2),
    status: "new",
    expiresAt: opportunityExpiry(now),
    createdAt: now,
    decidedAt: null,
    decisionReason: null,
    snoozedUntil: null,
  };
}

function stableToken(input: string): string {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
