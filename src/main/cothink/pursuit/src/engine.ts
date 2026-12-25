/**
 * The always-on closed loop: sense, measure distance to the ideal state,
 * detect stalls, plan a climb that respects energy and blast-radius limits,
 * emit actions for the host to execute, and record everything.
 *
 * Campaigns are immutable values; the engine swaps updated copies. Every
 * mutation is a value replacement, so snapshot, restore, and session bridging
 * are whole-state affairs with no hidden state.
 */

import {
  BlastRadius,
  CampaignStatus,
  DEFAULT_STALL_THRESHOLDS,
  ProjectionModel,
  PursuitActionKind,
  PursuitEventKind,
  StallGrade,
  StallKind,
  StallReason,
  distanceGrade,
  stableHash,
  withinBlastCeiling,
} from "./types.js";
import type {
  AwaySummary,
  Backplan,
  BackplanCheckpoint,
  BackplanVerdictValue,
  BlastRadiusValue,
  CampaignId,
  CampaignAwayNote,
  ClimbPlan,
  ClimbStep,
  DistanceMetric,
  DistanceReading,
  DistanceScore,
  EnergyLedgerEntry,
  EpochMs,
  MetricObservation,
  PlannedStep,
  PursuitAction,
  PursuitArchetype,
  PursuitCampaign,
  PursuitDiagnostics,
  PursuitEvent,
  PursuitPolicy,
  PursuitState,
  PursuitTickReport,
  SessionBridge,
  SkippedStep,
  StallGradeValue,
  StallSignal,
  StallThresholds,
  WorldInput,
} from "./types.js";

// ---------------------------------------------------------------------------
// Registry access — set once by the area's index or the host
// ---------------------------------------------------------------------------

export interface PursuitRegistries {
  archetypes: Readonly<Record<string, PursuitArchetype>>;
  policies: Readonly<Record<string, PursuitPolicy>>;
}

const EMPTY_REGISTRIES: PursuitRegistries = { archetypes: {}, policies: {} };

/** Built-in pacing policies for hosts that do not register their own. */
export const BASELINE_POLICIES: Readonly<Record<string, PursuitPolicy>> = {
  "conservative-climb": {
    key: "conservative-climb", name: "Conservative Climb",
    description: "Small, safe steps with generous patience; the default after a stall.",
    maxStepsPerTick: 2, spoonCapPerTick: 3, blastCeiling: BlastRadius.WriteLocal,
    stallPatienceTicks: 8, shrinkFloor: 1, allowPromptSteps: true, promptBudgetPerTick: 1,
    tickCadenceHintMs: 43_200_000, escalationLadder: ["steady-sprint"],
  },
  "steady-sprint": {
    key: "steady-sprint", name: "Steady Sprint",
    description: "Even, sustainable pace; the default for healthy campaigns.",
    maxStepsPerTick: 3, spoonCapPerTick: 5, blastCeiling: BlastRadius.WriteLocal,
    stallPatienceTicks: 5, shrinkFloor: 1, allowPromptSteps: true, promptBudgetPerTick: 1,
    tickCadenceHintMs: 21_600_000, escalationLadder: ["conservative-climb", "recovery-mode"],
  },
  "recovery-mode": {
    key: "recovery-mode", name: "Recovery Mode",
    description: "One easy win per tick while the user rebuilds; never zero.",
    maxStepsPerTick: 1, spoonCapPerTick: 2, blastCeiling: BlastRadius.ReadOnly,
    stallPatienceTicks: 10, shrinkFloor: 1, allowPromptSteps: false, promptBudgetPerTick: 0,
    tickCadenceHintMs: 43_200_000, escalationLadder: ["conservative-climb"],
  },
};

// ---------------------------------------------------------------------------
// Distance math
// ---------------------------------------------------------------------------

/** Normalize one observation into 0..1 against the metric's frame. */
export function normalizeReading(metric: DistanceMetric, observation: MetricObservation): number {
  const span = Math.abs(metric.target - metric.baseline) || 1;
  let raw = 0;
  switch (metric.family) {
    case "checklist": {
      const total = metric.checklist?.length ?? 1;
      const done = observation.doneItems?.length ?? 0;
      raw = total === 0 ? 0 : done / total;
      break;
    }
    case "ratio":
    case "streak":
    case "level":
      raw = Math.max(0, Math.min(1, observation.value / (metric.target || 1)));
      break;
    case "range": {
      const band = metric.band ?? { lo: metric.baseline, hi: metric.target };
      const mid = (band.lo + band.hi) / 2;
      const half = Math.max(1e-9, (band.hi - band.lo) / 2);
      const distance = Math.abs(observation.value - mid);
      raw = Math.max(0, 1 - distance / (half * 2));
      break;
    }
    case "counter":
    default:
      raw = Math.max(0, (observation.value - metric.baseline) / span);
      break;
  }
  return Math.max(0, Math.min(1, raw));
}

/** Aggregate the per-metric normalized readings into a 0..100 score. */
export function aggregateScore(metrics: readonly DistanceMetric[], readings: Readonly<Record<string, number>>): number {
  let weighted = 0;
  let weightSum = 0;
  for (const metric of metrics) {
    const value = readings[metric.id];
    if (value === undefined) continue;
    weighted += value * metric.weight;
    weightSum += metric.weight;
  }
  if (weightSum === 0) return 0;
  return Math.round((weighted / weightSum) * 1000) / 10;
}

/** Project a score line to its arrival time; null when it never arrives. */
export function projectArrival(
  scoreHistory: readonly DistanceScore[],
  model: "linear" | "decelerating",
  deceleration: number,
  horizonDays: number,
  confidenceFloor: number,
  target: number,
): { etaAt: EpochMs | null; confidence: number } {
  if (scoreHistory.length < 2) return { etaAt: null, confidence: confidenceFloor };
  const first = scoreHistory[0]!;
  const last = scoreHistory[scoreHistory.length - 1]!;
  const elapsed = Math.max(1, last.at - first.at);
  const gained = last.score - first.score;
  if (gained <= 0) return { etaAt: null, confidence: confidenceFloor };
  const remaining = target - last.score;
  if (remaining <= 0) return { etaAt: last.at, confidence: 0.95 };
  const perMs = gained / elapsed;
  let etaMs: number | null;
  if (model === "decelerating" && deceleration > 0) {
    const factor = Math.max(0.05, 1 - Math.exp(-deceleration * 4)) / Math.max(0.05, deceleration);
    etaMs = last.at + (remaining / perMs) * (factor || 1);
  } else {
    etaMs = last.at + remaining / perMs;
  }
  const horizonMs = horizonDays * 86_400_000;
  if (etaMs - last.at > horizonMs) return { etaAt: null, confidence: confidenceFloor };
  const dataConfidence = Math.min(0.9, 0.3 + scoreHistory.length / 40);
  return { etaAt: etaMs, confidence: Math.max(confidenceFloor, dataConfidence) };
}

// ---------------------------------------------------------------------------
// Stall detection
// ---------------------------------------------------------------------------

/** Detect stall signals from recent score history against thresholds. */
export function detectStalls(
  scoreHistory: readonly DistanceScore[],
  thresholds: StallThresholds,
  at: EpochMs,
): readonly StallSignal[] {
  const signals: StallSignal[] = [];
  if (scoreHistory.length < 3) return signals;
  const recent = scoreHistory.slice(-Math.max(thresholds.plateauReadings, thresholds.oscillationSpan));
  const last = recent[recent.length - 1]!;
  const window = recent.slice(0, -1);
  const first = recent[0]!;

  // Plateau: the last N readings within epsilon of the newest.
  const flat = window.slice(-thresholds.plateauReadings + 1)
    .every((s) => Math.abs(s.score - last.score) <= thresholds.plateauEpsilon * 100);
  if (flat && window.length >= thresholds.plateauReadings - 1) {
    signals.push({
      kind: StallKind.Plateau, grade: StallGrade.Warn, reason: StallReason.FlatReadings,
      evidence: `${thresholds.plateauReadings} readings within ${thresholds.plateauEpsilon * 100} points of ${last.score}`,
      firstAt: window[0]!.at, lastAt: at,
    });
  }

  // Regression: a drop over the window.
  if (last.score - first.score <= -thresholds.regressionDrop * 100) {
    signals.push({
      kind: StallKind.Regression, grade: StallGrade.Reversed, reason: StallReason.Drop,
      evidence: `dropped ${Math.round(first.score - last.score)} points over ${recent.length} readings`,
      firstAt: first.at, lastAt: at,
    });
  }

  // Oscillation: direction changes across the span.
  let swings = 0;
  for (let i = 2; i < recent.length; i++) {
    const a = recent[i - 2]!.score;
    const b = recent[i - 1]!.score;
    const c = recent[i]!.score;
    if ((b - a) * (c - b) < 0) swings++;
  }
  if (swings >= thresholds.oscillationSwings) {
    signals.push({
      kind: StallKind.Oscillation, grade: StallGrade.Warn, reason: StallReason.BackAndForth,
      evidence: `${swings} direction changes across ${recent.length} readings`,
      firstAt: first.at, lastAt: at,
    });
  }

  // Velocity loss: points per day under the floor.
  if (elapsedMsOf(recent) > 0) {
    const perDay = gainedOf(recent) / (elapsedMsOf(recent) / 86_400_000);
    if (perDay < thresholds.velocityFloor * 100 && gainedOf(recent) >= 0) {
      signals.push({
        kind: StallKind.VelocityLoss, grade: StallGrade.Watch, reason: StallReason.SlowClimb,
        evidence: `${Math.round(perDay * 10) / 10} points/day under the ${thresholds.velocityFloor * 100} floor`,
        firstAt: first.at, lastAt: at,
      });
    }
  }
  return signals;
}

function elapsedMsOf(history: readonly DistanceScore[]): number {
  if (history.length < 2) return 0;
  return Math.max(1, history[history.length - 1]!.at - history[0]!.at);
}

function gainedOf(history: readonly DistanceScore[]): number {
  if (history.length === 0) return 0;
  return history[history.length - 1]!.score - history[0]!.score;
}

/** Worst grade across the active stall set. */
export function worstStallGrade(stalls: readonly StallSignal[]): StallGradeValue {
  let worst: StallGradeValue = StallGrade.None;
  for (const s of stalls) {
    if (rankOf(s.grade) > rankOf(worst)) worst = s.grade;
  }
  return worst;
}

function rankOf(grade: StallGradeValue): number {
  switch (grade) {
    case StallGrade.Reversed: return 4;
    case StallGrade.Stalled: return 3;
    case StallGrade.Warn: return 2;
    case StallGrade.Watch: return 1;
    default: return 0;
  }
}

// ---------------------------------------------------------------------------
// Climb planning
// ---------------------------------------------------------------------------

/** Plan one tick's climb under a policy. Pure: nothing executes here. */
export function planClimb(
  campaign: PursuitCampaign,
  archetype: PursuitArchetype | null,
  policy: PursuitPolicy,
  world: WorldInput,
  phaseIntensity: number,
): ClimbPlan {
  const reasons: string[] = [];
  const skipped: SkippedStep[] = [];
  const menu = archetype?.climbMenu ?? [];
  const activePhase = campaign.phaseId;
  const landed = new Set(campaign.landedSteps);

  // Budget: energy first, shrunk not zero.
  let spoonBudget = Math.min(policy.spoonCapPerTick * Math.max(0.5, phaseIntensity), world.availableSpoons);
  const lowEnergy = world.availableSpoons < 3;
  if (lowEnergy) {
    spoonBudget = Math.max(policy.shrinkFloor, Math.min(spoonBudget, 2));
    reasons.push(`low energy (${world.availableSpoons} spoons): budget capped at ${spoonBudget}, never zero`);
  }
  let maxSteps = Math.max(1, Math.round(policy.maxStepsPerTick * Math.max(0.5, phaseIntensity)));
  let promptBudget = policy.allowPromptSteps && world.userReachable ? policy.promptBudgetPerTick : 0;
  if (!policy.allowPromptSteps) reasons.push("policy forbids prompt-first steps this tick");
  if (!world.userReachable && policy.allowPromptSteps) reasons.push("user not reachable: prompt steps held back");

  const worst = worstStallGrade(campaign.activeStalls);
  if (worst === StallGrade.Stalled || worst === StallGrade.Reversed) {
    maxSteps = 1;
    reasons.push("stall active: one careful step, read-only reach preferred");
  }

  const steps: PlannedStep[] = [];
  let spent = 0;
  const recentTitles = new Set(campaign.stepOutcomes.slice(-3).map((o) => o.stepId));

  for (const step of menu) {
    if (steps.length >= maxSteps) break;
    if (spent + step.spoonCost > spoonBudget && steps.length > 0) {
      skipped.push({ stepId: step.id, title: step.title, reason: "budget exhausted" });
      continue;
    }
    if (step.phases.length > 0 && !step.phases.includes(activePhase)) {
      skipped.push({ stepId: step.id, title: step.title, reason: `belongs to ${step.phases.join(", ")}` });
      continue;
    }
    if (!withinBlastCeiling(step.blastRadius, policy.blastCeiling)) {
      skipped.push({ stepId: step.id, title: step.title, reason: `blast ${step.blastRadius} over ceiling ${policy.blastCeiling}` });
      continue;
    }
    if (step.requiresPrompt && promptBudget <= 0) {
      skipped.push({ stepId: step.id, title: step.title, reason: "needs a prompt and none are budgeted" });
      continue;
    }
    const missingPrereq = step.prerequisites.find((p) => !landed.has(p));
    if (missingPrereq) {
      skipped.push({ stepId: step.id, title: step.title, reason: `waits on ${missingPrereq}` });
      continue;
    }
    if (recentTitles.has(step.id) && campaign.stepOutcomes.slice(-1).some((o) => o.stepId === step.id && o.outcome === "failed")) {
      skipped.push({ stepId: step.id, title: step.title, reason: "just failed; variety before retry" });
      continue;
    }
    let cost = step.spoonCost;
    let shrunk = false;
    if (cost > spoonBudget - spent && step.shrinkable && spoonBudget - spent >= 1) {
      cost = Math.max(1, Math.floor(spoonBudget - spent));
      shrunk = true;
      reasons.push(`shrunk "${step.title}" to ${cost} spoons — smaller, never zero`);
    }
    if (cost > spoonBudget - spent) {
      skipped.push({ stepId: step.id, title: step.title, reason: "does not fit even shrunk" });
      continue;
    }
    if (step.requiresPrompt) promptBudget -= 1;
    spent += cost;
    steps.push({
      step,
      spoonCost: cost,
      shrunk,
      reason: shrunk ? "shrunk to fit the battery" : `fits: ${cost} of ${spoonBudget} spoons`,
    });
  }

  if (steps.length === 0) {
    reasons.push("no step fit this tick; the campaign logs it and tries again next tick");
  }
  return {
    tickAt: world.at, steps, skipped, spoonBudget,
    blastCeiling: policy.blastCeiling, policyKey: policy.key, reasons,
  };
}

// ---------------------------------------------------------------------------
// Backplanning
// ---------------------------------------------------------------------------

/** Reason backward from a deadline; verdict plus checkpoints. */
export function backplanFromDeadline(
  deadline: EpochMs | undefined,
  now: EpochMs,
  currentScore: number,
  targetScore: number,
): Backplan | null {
  if (!deadline || deadline <= now) return null;
  const days = Math.max(1, (deadline - now) / 86_400_000);
  const remaining = Math.max(0, targetScore - currentScore);
  const requiredVelocity = remaining / days;
  const checkpoints: BackplanCheckpoint[] = [];
  for (const atProgress of [0.25, 0.5, 0.75]) {
    checkpoints.push({
      atProgress,
      shouldBeAt: currentScore + remaining * atProgress,
      by: now + (deadline - now) * atProgress,
    });
  }
  let verdict: BackplanVerdictValue = "feasible";
  let rationale = `need ${Math.round(requiredVelocity * 10) / 10} points/day over ${Math.round(days)} days`;
  if (requiredVelocity > 2.5) {
    verdict = "infeasible";
    rationale += "; that pace is not sustainable — rescope, extend, or split the goal";
  } else if (requiredVelocity > 1.2) {
    verdict = "tight";
    rationale += "; doable only with protected blocks — the planner should claim them early";
  }
  return { verdict, requiredVelocity, checkpoints, rationale };
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

export interface PursuitEngineOptions {
  registries?: PursuitRegistries;
  historyLimit?: number;
  logLimit?: number;
}

/** One instance per process; owns every campaign's loop. */
export class PursuitEngine {
  private readonly campaigns = new Map<CampaignId, PursuitCampaign>();
  private readonly order: CampaignId[] = [];
  private readonly policyOverrides = new Map<CampaignId, string>();
  private readonly registries: PursuitRegistries;
  private readonly historyLimit: number;
  private readonly logLimit: number;
  private tickCounter = 0;
  private lastTickAt?: EpochMs;

  constructor(options: PursuitEngineOptions = {}) {
    this.registries = options.registries ?? EMPTY_REGISTRIES;
    this.historyLimit = options.historyLimit ?? 120;
    this.logLimit = options.logLimit ?? 200;
  }

  private archetypeOf(campaign: PursuitCampaign): PursuitArchetype | null {
    return this.registries.archetypes[campaign.archetypeKey] ?? null;
  }

  private policyOf(campaign: PursuitCampaign): PursuitPolicy {
    const override = this.policyOverrides.get(campaign.id);
    const wanted = override ?? campaign.policyKey;
    return this.registries.policies[wanted] ?? BASELINE_POLICIES[wanted] ?? BASELINE_POLICIES["steady-sprint"]!;
  }

  private thresholdsFor(campaign: PursuitCampaign): StallThresholds {
    const archetype = this.archetypeOf(campaign);
    if (!archetype) return DEFAULT_STALL_THRESHOLDS;
    const phase = archetype.phases.find((p) => p.id === campaign.phaseId);
    if (phase) return phase.stallThresholds;
    return archetype.stallThresholds.perPhase[campaign.phaseId] ?? archetype.stallThresholds.defaults;
  }

  // -- lifecycle ------------------------------------------------------------

  /** Register a campaign from a template. Nothing is specialized yet. */
  register(
    id: CampaignId,
    archetypeKey: string,
    goal: PursuitCampaign["goal"],
    at: EpochMs,
    policyKey = "steady-sprint",
  ): PursuitCampaign | null {
    if (this.campaigns.has(id)) return this.campaigns.get(id) ?? null;
    const archetype = this.archetypeOfByKey(archetypeKey);
    const phaseId = archetype?.phases[0]?.id ?? "phase.1";
    const milestones = (archetype?.milestones ?? []).map((m) => ({ ...m, reached: false, celebrated: false }));
    const campaign: PursuitCampaign = {
      id, goal, archetypeKey, policyKey,
      status: CampaignStatus.Draft, startedAt: at,
      phaseId, phaseEnteredAt: at, stabilityTicks: 0,
      milestones, readingHistory: [], scoreHistory: [],
      log: [{ at, kind: "info", text: `campaign registered from template ${archetypeKey}` }],
      landedSteps: [], stepOutcomes: [], energyLedger: [], activeStalls: [],
      ticks: 0, stepsLanded: 0,
    };
    this.campaigns.set(id, campaign);
    this.order.push(id);
    return campaign;
  }

  private archetypeOfByKey(key: string): PursuitArchetype | null {
    return this.registries.archetypes[key] ?? null;
  }

  /** Move a campaign from draft to active. */
  start(id: CampaignId, at: EpochMs): PursuitCampaign | null {
    return this.transition(id, (c) => ({
      ...c, status: CampaignStatus.Active,
      startedAt: c.startedAt === 0 ? at : c.startedAt,
      log: pushLog(c, at, "info", "campaign started"),
    }));
  }

  /** Pause with a reason. */
  pause(id: CampaignId, at: EpochMs, reason: string): PursuitCampaign | null {
    return this.transition(id, (c) => ({
      ...c, status: CampaignStatus.Paused, pauseReason: reason,
      log: pushLog(c, at, "info", "paused: " + reason),
    }));
  }

  /** Resume a paused campaign. */
  resume(id: CampaignId, at: EpochMs): PursuitCampaign | null {
    return this.transition(id, (c) => ({
      ...c, status: CampaignStatus.Active, log: pushLog(c, at, "info", "resumed"),
    }));
  }

  /** Retire for good. */
  retire(id: CampaignId, at: EpochMs): PursuitCampaign | null {
    return this.transition(id, (c) => ({
      ...c, status: CampaignStatus.Retired, log: pushLog(c, at, "info", "retired"),
    }));
  }

  /** Force a campaign onto a policy (used by escalation and recovery). */
  overridePolicy(id: CampaignId, policyKey: string): void {
    this.policyOverrides.set(id, policyKey);
  }

  /** Clear a policy override. */
  clearPolicyOverride(id: CampaignId): void {
    this.policyOverrides.delete(id);
  }

  /** Report a step outcome back into the campaign. */
  reportOutcome(
    id: CampaignId,
    stepId: string,
    title: string,
    outcome: "landed" | "shrunk" | "skipped" | "failed",
    at: EpochMs,
    note = "",
  ): PursuitCampaign | null {
    return this.transition(id, (c) => ({
      ...c,
      landedSteps: outcome === "landed" || outcome === "shrunk" ? [...c.landedSteps, stepId] : c.landedSteps,
      stepsLanded: outcome === "landed" || outcome === "shrunk" ? c.stepsLanded + 1 : c.stepsLanded,
      stepOutcomes: cap([...c.stepOutcomes, { stepId, title, outcome, at, note }], 80),
      log: pushLog(c, at, "outcome", `"${title}" ${outcome}${note ? ": " + note : ""}`),
    }));
  }

  // -- the tick --------------------------------------------------------------

  /** Run one sense-decide-act cycle for one campaign. Returns actions to host. */
  tick(id: CampaignId, world: WorldInput, observations: readonly MetricObservation[]): PursuitTickReport | null {
    const existing = this.campaigns.get(id);
    if (!existing || existing.status !== CampaignStatus.Active) return null;
    const archetype = this.archetypeOf(existing);
    const policy = this.policyOf(existing);

    // Sense: normalize observations into readings.
    const readings: DistanceReading[] = [];
    const byMetric: Record<string, number> = {};
    for (const metric of archetype?.metrics ?? []) {
      const obs = observations.find((o) => o.metricId === metric.id);
      if (!obs) continue;
      const normalized = normalizeReading(metric, obs);
      byMetric[metric.id] = normalized;
      readings.push({ at: world.at, metricId: metric.id, normalized, raw: obs.value });
    }

    // Measure: aggregate score.
    const score = aggregateScore(archetype?.metrics ?? [], byMetric);
    const scoreEntry: DistanceScore = { at: world.at, score, grade: distanceGrade(score) };

    // Detect stalls.
    const thresholds = this.thresholdsFor(existing);
    const stalls = detectStalls([...existing.scoreHistory, scoreEntry], thresholds, world.at);
    const worst = worstStallGrade(stalls);

    // Plan the climb.
    const phase = archetype?.phases.find((p) => p.id === existing.phaseId) ?? null;
    const intensity = phase?.intensity ?? 1;
    const plan = planClimb(existing, archetype, policy, world, intensity);

    // Milestones and phase transitions.
    const events: PursuitEvent[] = [];
    let milestones = existing.milestones;
    for (const m of milestones) {
      if (!m.reached && score >= m.threshold) {
        milestones = milestones.map((x) => (x.id === m.id ? { ...x, reached: true, reachedAt: world.at } : x));
        events.push({
          kind: PursuitEventKind.MilestoneReached, campaignId: id, at: world.at,
          note: `milestone "${m.title}" reached at ${score}`,
        });
      }
    }
    let phaseId = existing.phaseId;
    let phaseEnteredAt = existing.phaseEnteredAt;
    let stabilityTicks = existing.stabilityTicks;
    if (phase && worst === StallGrade.None) {
      stabilityTicks += 1;
      if (stabilityTicks >= phase.stabilityTicksRequired && score >= Math.round(phase.exitProgress * 100)) {
        const next = archetype?.phases.find((p) => p.entryProgress >= phase.exitProgress - 1e-9 && p.id !== phase.id) ?? null;
        if (next) {
          phaseId = next.id;
          phaseEnteredAt = world.at;
          stabilityTicks = 0;
          events.push({
            kind: PursuitEventKind.PhaseEntered, campaignId: id, at: world.at,
            note: `phase ${next.name} entered at ${score}`,
          });
        }
      }
    } else {
      stabilityTicks = 0;
    }

    // Reversal policy.
    const reversal = archetype?.reversal ?? null;
    let policyKey = policy.key;
    const energyVerdict: EnergyLedgerEntry["verdict"] =
      plan.steps.length === 0 ? "empty" : plan.steps.some((s) => s.shrunk) ? "shrunk" : "fit";
    if (worst === StallGrade.Reversed && reversal) {
      events.push({
        kind: PursuitEventKind.ReversalTriggered, campaignId: id, at: world.at,
        note: `reversal: ${stalls.map((s) => s.evidence).join("; ")}`,
      });
      if (reversal.recoveryPolicyKey !== policy.key) {
        policyKey = reversal.recoveryPolicyKey;
        this.overridePolicy(id, reversal.recoveryPolicyKey);
        events.push({
          kind: PursuitEventKind.RecoveryEngaged, campaignId: id, at: world.at,
          note: `switched to ${reversal.recoveryPolicyKey}`,
        });
      }
      if (score < reversal.consultUserBelowScore) {
        events.push({
          kind: PursuitEventKind.StallDetected, campaignId: id, at: world.at,
          note: `score ${score} below consult floor ${reversal.consultUserBelowScore}: the campaign asks instead of guessing`,
        });
      }
    }

    // Emit actions for the host to execute or show.
    const actions: PursuitAction[] = [];
    for (const planned of plan.steps) {
      actions.push({
        kind: PursuitActionKind.PlanStep, campaignId: id, at: world.at,
        title: planned.step.title, detail: planned.step.detail,
        spoonCost: planned.spoonCost, blastRadius: planned.step.blastRadius,
      });
      if (planned.step.requiresPrompt) {
        actions.push({
          kind: PursuitActionKind.AskUser, campaignId: id, at: world.at,
          title: planned.step.title, detail: planned.step.detail,
          spoonCost: 0, blastRadius: BlastRadius.ReadOnly,
        });
      }
    }
    for (const m of milestones) {
      if (m.reached && !m.celebrated) {
        actions.push({
          kind: PursuitActionKind.Celebrate, campaignId: id, at: world.at,
          title: m.title, detail: m.proof, spoonCost: 0, blastRadius: BlastRadius.ReadOnly,
        });
        milestones = milestones.map((x) => (x.id === m.id ? { ...x, celebrated: true, celebratedAt: world.at } : x));
      }
    }

    // Swap in the updated campaign.
    const updated: PursuitCampaign = {
      ...existing,
      phaseId, phaseEnteredAt, stabilityTicks, milestones,
      readingHistory: cap([...existing.readingHistory, ...readings], this.historyLimit),
      scoreHistory: cap([...existing.scoreHistory, scoreEntry], this.historyLimit),
      activeStalls: stalls,
      energyLedger: cap(
        [...existing.energyLedger, { at: world.at, planned: plan.spoonBudget, available: world.availableSpoons, verdict: energyVerdict }],
        60,
      ),
      log: pushLog(
        existing, world.at, "tick",
        `tick ${existing.ticks + 1}: score ${score} (${scoreEntry.grade}), ${plan.steps.length} step(s) planned, energy ${energyVerdict}`,
      ),
      ticks: existing.ticks + 1,
      stepsLanded: existing.stepsLanded,
      lastTickAt: world.at,
      policyKey,
    };
    this.campaigns.set(id, updated);
    this.tickCounter += 1;
    this.lastTickAt = world.at;
    return {
      tick: { campaignId: id, at: world.at, score, grade: scoreEntry.grade, stalls, plan },
      actions, events,
    };
  }

  // -- views -----------------------------------------------------------------

  campaign(id: CampaignId): PursuitCampaign | null {
    return this.campaigns.get(id) ?? null;
  }

  allCampaigns(): readonly PursuitCampaign[] {
    return this.order.map((id) => this.campaigns.get(id)).filter((c): c is PursuitCampaign => c !== null);
  }

  activeCampaigns(): readonly PursuitCampaign[] {
    return this.allCampaigns().filter((c) => c.status === CampaignStatus.Active);
  }

  /** Backplan for a campaign, if it has a deadline. */
  backplan(id: CampaignId, now: EpochMs): Backplan | null {
    const campaign = this.campaigns.get(id);
    if (!campaign) return null;
    const current = campaign.scoreHistory.at(-1)?.score ?? 0;
    return backplanFromDeadline(campaign.goal.deadline, now, current, 100);
  }

  /** Projection for a campaign under its template's model. */
  projection(id: CampaignId, target = 100): { etaAt: EpochMs | null; confidence: number } {
    const campaign = this.campaigns.get(id);
    if (!campaign) return { etaAt: null, confidence: 0 };
    const archetype = this.archetypeOf(campaign);
    const model = archetype?.projection.model ?? ProjectionModel.Linear;
    const deceleration = archetype?.projection.deceleration ?? 0;
    const horizonDays = archetype?.projection.horizonDays ?? 180;
    const floor = archetype?.projection.confidenceFloor ?? 0.15;
    return projectArrival(campaign.scoreHistory, model, deceleration, horizonDays, floor, target);
  }

  /** What happened while the user was away, as pure data. */
  awaySince(since: EpochMs, now: EpochMs): AwaySummary {
    const notes: CampaignAwayNote[] = [];
    for (const campaign of this.activeCampaigns()) {
      const window = campaign.scoreHistory.filter((s) => s.at >= since);
      const first = window[0]?.score ?? null;
      const last = window.at(-1)?.score ?? null;
      const moved = first !== null && last !== null
        ? (last - first >= 3 ? `climbed ${Math.round(last - first)} points to ${last}` :
           last - first <= -3 ? `lost ${Math.round(first - last)} points` : "held roughly flat")
        : "no readings while you were away";
      const stalled = campaign.activeStalls.length > 0
        ? `stall: ${campaign.activeStalls[0]!.evidence}`
        : "no stall active";
      notes.push({ campaignId: campaign.id, title: campaign.goal.title, moved, stalled, openLoop: planOpenLoop(campaign) });
    }
    const climbing = notes.filter((n) => n.moved.startsWith("climbed")).length;
    const headline = notes.length === 0
      ? "no active campaigns while you were away"
      : `${climbing} of ${notes.length} campaign(s) climbed while you were away`;
    return { since, now, notes, headline };
  }

  stats(): PursuitDiagnostics {
    const all = this.allCampaigns();
    const active = all.filter((c) => c.status === CampaignStatus.Active);
    return {
      campaigns: all.length,
      active: active.length,
      paused: all.filter((c) => c.status === CampaignStatus.Paused).length,
      completed: all.filter((c) => c.status === CampaignStatus.Completed).length,
      retired: all.filter((c) => c.status === CampaignStatus.Retired).length,
      totalTicks: all.reduce((sum, c) => sum + c.ticks, 0),
      totalStepsLanded: all.reduce((sum, c) => sum + c.stepsLanded, 0),
      campaignsStalled: active.filter((c) => c.activeStalls.some((s) => s.grade === StallGrade.Stalled)).length,
      campaignsReversed: active.filter((c) => c.activeStalls.some((s) => s.grade === StallGrade.Reversed)).length,
    };
  }

  // -- bridge ----------------------------------------------------------------

  snapshot(): PursuitState {
    return {
      campaigns: this.allCampaigns(),
      tickCounter: this.tickCounter,
      lastTickAt: this.lastTickAt,
      policyOverrides: Object.fromEntries(this.policyOverrides),
    };
  }

  restore(state: PursuitState): void {
    this.campaigns.clear();
    this.order.length = 0;
    this.policyOverrides.clear();
    for (const campaign of state.campaigns) {
      this.campaigns.set(campaign.id, campaign);
      this.order.push(campaign.id);
    }
    for (const [id, key] of Object.entries(state.policyOverrides)) {
      this.policyOverrides.set(id, key);
    }
    this.tickCounter = state.tickCounter;
    this.lastTickAt = state.lastTickAt;
  }

  freeze(at: EpochMs): SessionBridge {
    return { frozenAt: at, state: this.snapshot(), resumeToken: `pursuit-${stableHash(String(at))}` };
  }

  // -- internals -------------------------------------------------------------

  private transition(id: CampaignId, apply: (c: PursuitCampaign) => PursuitCampaign): PursuitCampaign | null {
    const existing = this.campaigns.get(id);
    if (!existing) return null;
    const updated = apply(existing);
    this.campaigns.set(id, updated);
    return updated;
  }
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function cap<T>(items: readonly T[], limit: number): readonly T[] {
  return items.length > limit ? items.slice(items.length - limit) : items;
}

function pushLog(
  campaign: PursuitCampaign,
  at: EpochMs,
  kind: PursuitCampaign["log"][number]["kind"],
  text: string,
): PursuitCampaign["log"] {
  return cap([...campaign.log, { at, kind, text }], 200);
}

function planOpenLoop(campaign: PursuitCampaign): string {
  const lastOutcome = campaign.stepOutcomes.at(-1);
  if (lastOutcome && lastOutcome.outcome === "failed") {
    return `last step "${lastOutcome.title}" failed and waits on a retry`;
  }
  if (campaign.activeStalls.length > 0) return "the stall wants a decision: rescope, push, or pause";
  return "the climb continues on plan";
}
