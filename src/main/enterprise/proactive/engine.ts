/**
 * SelfImpulse Enterprise Agent Platform
 * src/proactive/engine.ts
 *
 * PROACTIVE MODE — research-backed implementation.
 *
 * Grounded in:
 *   [1] "Proactive Agent: Shifting LLM Agents from Reactive Responses to
 *       Active Assistance" (arXiv:2410.12361) — the ProAct architecture:
 *       real-world activity collection -> proactive task prediction ->
 *       human accept/reject annotation -> reward model simulating human
 *       judgment -> ProactiveBench (6,790 events).
 *   [2] "ContextAgent: Context-Aware Proactive LLM Agents with Open-world
 *       Sensory Perceptions" (arXiv:2505.14668) — multi-signal context
 *       perception feeding task prediction.
 *   [3] "ProactiveVA: Proactive Visual Analytics with LLM-Based UI Agent"
 *       (arXiv:2507.18165) — screen-context monitoring for proactive
 *       assistance.
 *   [4] "Levels of Autonomy for AI Agents" (arXiv:2506.12469) — autonomy
 *       certificates governing what a proactive action may do.
 *
 * Pipeline (mirrors [1]):
 *   Signals  -> Perception buffer (deduped, decayed, residency-scoped)
 *           -> Anticipation model (predicts upcoming needs with evidence)
 *           -> Reward model (simulated-human judgement: accept/reject)
 *           -> Autonomy gate (certificate check + risk tier + HITL policy)
 *           -> Execution via the standard orchestrator (never a side door)
 *           -> Outcome learning (judgements update prediction weights)
 *
 * Hard rules:
 *   - Proactive actions run ONLY through the same orchestrator + gateway
 *     security pipeline as reactive ones (no privilege side door).
 *   - Every proactive execution carries a valid autonomy certificate; if
 *     none covers the suggested action, it downgrades to L0 (propose only).
 *   - Idle-time compute ([1] ProAct) is used for anticipation + prep, not
 *     for unsupervised world-changing actions.
 */

import type {
  AnticipatedNeed,
  AutonomyCertificate,
  AutonomyLevel,
  FourTuple,
  Observation,
  ProactiveJudgement,
  ProactiveSignal,
  ProactiveSignalKind,
  RiskTier,
  HumanPrincipal,
} from '../core/types.js';
import { AuditLog } from '../security/audit/audit-log.js';
import { sha256Hex } from '../security/crypto/hash.js';

// ---------------------------------------------------------------------------
// Perception buffer (ContextAgent-style multi-signal perception)
// ---------------------------------------------------------------------------

export interface PerceptionBufferConfig {
  /** Signals older than this are dropped (ms). */
  retentionMs: number;
  /** Max signals per kind. */
  perKindCapacity: number;
  /** Dedupe window: identical payload within window collapses. */
  dedupeWindowMs: number;
}

const DEFAULT_PERCEPTION_CONFIG: PerceptionBufferConfig = {
  retentionMs: 6 * 60 * 60 * 1000,
  perKindCapacity: 128,
  dedupeWindowMs: 60_000,
};

/** Weight of each signal kind when scoring anticipation (ContextAgent). */
const SIGNAL_KIND_WEIGHT: Readonly<Record<ProactiveSignalKind, number>> = {
  'screen-context': 0.5,
  'calendar-event': 0.8,
  'idle-window': 0.6,
  'email-digest': 0.5,
  'ticket-burst': 0.9,
  'ledger-anomaly': 0.95,
  'access-review-due': 0.85,
  'cost-threshold': 0.8,
  'compliance-deadline': 0.9,
  'sensor-context': 0.4,
  'schedule-cron': 0.3,
  'contract-expiry': 0.75,
};

export class PerceptionBuffer {
  private readonly config: PerceptionBufferConfig;
  private readonly signals: ProactiveSignal[] = [];
  private readonly seenPayloadHashes = new Map<string, number>();

  constructor(config: Partial<PerceptionBufferConfig> = {}) {
    this.config = { ...DEFAULT_PERCEPTION_CONFIG, ...config };
  }

  /** Ingest a signal. Returns false when deduped. */
  ingest(signal: ProactiveSignal): boolean {
    const now = signal.observedAtMs;
    const payloadHash = hashPayload(signal.kind, signal.payload);
    const lastSeen = this.seenPayloadHashes.get(payloadHash);
    if (lastSeen !== undefined && now - lastSeen < this.config.dedupeWindowMs) {
      return false; // dedupe
    }
    this.seenPayloadHashes.set(payloadHash, now);
    this.signals.push(signal);
    this.evict(signal.kind, now);
    return true;
  }

  /** Signals visible for anticipation right now. */
  snapshot(nowMs: number): readonly ProactiveSignal[] {
    return this.signals.filter((s) => nowMs - s.observedAtMs <= this.config.retentionMs);
  }

  /** Signals of one kind (analysis helpers). */
  byKind(kind: ProactiveSignalKind, nowMs: number): readonly ProactiveSignal[] {
    return this.snapshot(nowMs).filter((s) => s.kind === kind);
  }

  private evict(kind: ProactiveSignalKind, nowMs: number): void {
    // Retention sweep + per-kind capacity trim.
    for (let i = this.signals.length - 1; i >= 0; i--) {
      if (nowMs - this.signals[i].observedAtMs > this.config.retentionMs) {
        this.signals.splice(i, 1);
      }
    }
    const ofKind = this.signals.filter((s) => s.kind === kind);
    if (ofKind.length > this.config.perKindCapacity) {
      const excess = ofKind.length - this.config.perKindCapacity;
      const toRemove = new Set(ofKind.slice(0, excess).map((s) => s.signalId));
      for (let i = this.signals.length - 1; i >= 0 && toRemove.size > 0; i--) {
        if (toRemove.has(this.signals[i].signalId)) {
          this.signals.splice(i, 1);
          toRemove.delete(this.signals[i]?.signalId ?? '');
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Anticipation model (ProAct task prediction)
// ---------------------------------------------------------------------------

/** Learned weights, updated by outcome feedback (per-tenant). */
export interface AnticipationWeights {
  /** base weight per signal kind (decays toward SIGNAL_KIND_WEIGHT). */
  kindWeights: Record<string, number>;
  /** successful proactive actions per objective template. */
  objectiveTemplates: Record<string, { accepted: number; rejected: number }>;
  /** total predictions made. */
  totalPredictions: number;
}

export const INITIAL_WEIGHTS: AnticipationWeights = {
  kindWeights: Object.fromEntries(Object.entries(SIGNAL_KIND_WEIGHT).map(([k, v]) => [k, v])),
  objectiveTemplates: {},
  totalPredictions: 0,
};

/** The anticipation interface — model adapter produces candidate needs. */
export interface AnticipationModel {
  /**
   * Predict upcoming needs from the current perception snapshot.
   * Mirrors ProAct's proactive task prediction stage.
   */
  predict(signals: readonly ProactiveSignal[], weights: AnticipationWeights): Promise<readonly AnticipatedNeed[]>;
}

/** Deterministic rule-based anticipation (used when no model is attached). */
export class RuleBasedAnticipation implements AnticipationModel {
  async predict(signals: readonly ProactiveSignal[], weights: AnticipationWeights): Promise<readonly AnticipatedNeed[]> {
    const out: AnticipatedNeed[] = [];
    for (const signal of signals) {
      const candidate = this.ruleFor(signal, weights);
      if (candidate && candidate.predictedScore >= 0.35) out.push(candidate);
    }
    // Sort by score, keep top 8.
    return out.sort((a, b) => b.predictedScore - a.predictedScore).slice(0, 8);
  }

  private ruleFor(signal: ProactiveSignal, weights: AnticipationWeights): AnticipatedNeed | null {
    const kindWeight = weights.kindWeights[signal.kind] ?? 0.5;
    const base = SIGNAL_KIND_WEIGHT[signal.kind] ?? 0.5;
    const score = Math.min(0.99, (kindWeight + base) / 2 * signal.confidence + 0.15);
    const objective = this.objectiveFor(signal);
    if (!objective) return null;
    return {
      predictionId: 'pred_' + signal.signalId,
      objective,
      rationale: `signal ${signal.kind} from ${signal.source} (confidence ${signal.confidence.toFixed(2)})`,
      evidenceSignalIds: [signal.signalId],
      predictedScore: score,
      autonomyLevel: autonomyFor(signal.kind),
      riskTier: riskFor(signal.kind),
      suggestedFourTuple: null as unknown as FourTuple,
    };
  }

  private objectiveFor(signal: ProactiveSignal): string | null {
    switch (signal.kind) {
      case 'ledger-anomaly':
        return 'Reconcile the detected ledger anomaly and draft adjusting entries with evidence';
      case 'ticket-burst':
        return 'Triage the incoming ticket burst, classify severity and propose remediations';
      case 'access-review-due':
        return 'Run the due access review: find overprivileged accounts and prepare revocation list';
      case 'cost-threshold':
        return 'Analyze AI spend that crossed the threshold and produce per-team attribution';
      case 'compliance-deadline':
        return 'Prepare the compliance report due for the approaching deadline with citations';
      case 'contract-expiry':
        return 'Review contracts expiring in the next 30 days and flag renewal decisions';
      case 'calendar-event':
        return 'Prepare a briefing for the upcoming calendar event with related context';
      case 'email-digest':
        return 'Summarize unread threads needing action and draft responses for approval';
      case 'idle-window':
        return 'Use the idle window to refresh stale context caches and pre-build reports';
      default:
        return null;
    }
  }
}

function autonomyFor(kind: ProactiveSignalKind): AutonomyLevel {
  switch (kind) {
    case 'ledger-anomaly':
    case 'access-review-due':
      return 'L1-supervised';      // world-affecting -> per-action approval
    case 'ticket-burst':
    case 'compliance-deadline':
    case 'cost-threshold':
    case 'contract-expiry':
      return 'L2-batched';        // batches approved once
    case 'email-digest':
    case 'calendar-event':
    case 'idle-window':
      return 'L3-supervised-autonomy'; // interruptible
    default:
      return 'L0-advisory';       // propose only
  }
}

function riskFor(kind: ProactiveSignalKind): RiskTier {
  switch (kind) {
    case 'ledger-anomaly':
      return 'high';
    case 'access-review-due':
      return 'high';
    case 'cost-threshold':
      return 'medium';
    case 'compliance-deadline':
    case 'contract-expiry':
      return 'medium';
    default:
      return 'low';
  }
}

// ---------------------------------------------------------------------------
// Reward model (ProAct: simulating human accept/reject judgment)
// ---------------------------------------------------------------------------

export interface RewardModelFeatures {
  predictedScore: number;
  /** Was a similar suggestion accepted before? [0..1]. */
  historicalAcceptRate: number;
  /** Does it need high-risk tools? [0..1, higher = riskier]. */
  riskPenalty: number;
  /** Time-of-day / interruption cost factor [0..1]. */
  interruptionCost: number;
  /** Whether the human is present (session fresh). */
  humanPresent: boolean;
}

/** Feature vector for the simulated-human judgment. */
export function featuresFor(need: AnticipatedNeed, weights: AnticipationWeights, humanPresent: boolean): RewardModelFeatures {
  const templateStats = weights.objectiveTemplates[normalizeTemplate(need.objective)];
  const historicalAcceptRate = templateStats
    ? templateStats.accepted / Math.max(1, templateStats.accepted + templateStats.rejected)
    : 0.5;
  const riskPenalty = need.riskTier === 'critical' ? 1.0 : need.riskTier === 'high' ? 0.7 : need.riskTier === 'medium' ? 0.4 : 0.1;
  return {
    predictedScore: need.predictedScore,
    historicalAcceptRate,
    riskPenalty,
    interruptionCost: humanPresent ? 0.2 : 0.05,
    humanPresent,
  };
}

/**
 * Linear reward model with hand-calibrated weights (production replaces
 * with a fine-tuned judge per ProAct). Threshold 0.5 = accept.
 */
export class ProactiveRewardModel {
  private readonly weights = {
    prediction: 0.55,
    historical: 0.3,
    risk: -0.35,
    interruption: -0.15,
    presence: 0.1,
    bias: 0.0,
  };

  judge(need: AnticipatedNeed, features: RewardModelFeatures): ProactiveJudgement {
    const score =
      this.weights.prediction * features.predictedScore +
      this.weights.historical * features.historicalAcceptRate +
      this.weights.risk * features.riskPenalty +
      this.weights.interruption * features.interruptionCost +
      this.weights.presence * (features.humanPresent ? 1 : 0) +
      this.weights.bias;
    const clamped = Math.max(0, Math.min(1, score));
    const accepted = clamped >= 0.5;
    return {
      predictionId: need.predictionId,
      accepted,
      rewardScore: Math.round(clamped * 1000) / 1000,
      reason: accepted
        ? `score ${clamped.toFixed(3)} >= 0.5; risk ${features.riskPenalty}, history ${features.historicalAcceptRate.toFixed(2)}`
        : `score ${clamped.toFixed(3)} < 0.5; too risky/interruptive for current context`,
      decidedAtMs: Date.now(),
      humanOverride: 'none',
    };
  }
}

// ---------------------------------------------------------------------------
// Autonomy certificate authority (arXiv:2506.12469)
// ---------------------------------------------------------------------------

export class AutonomyAuthority {
  private readonly certificates = new Map<string, AutonomyCertificate>();

  issue(cert: AutonomyCertificate): void {
    this.certificates.set(cert.certificateId, { ...cert });
  }

  revoke(certificateId: string): boolean {
    return this.certificates.delete(certificateId);
  }

  /** The highest autonomy level an agent holds for a tool scope. */
  effectiveLevel(agentId: string, toolScope: string, nowMs: number): AutonomyLevel {
    let best: AutonomyLevel = 'L0-advisory';
    const order: AutonomyLevel[] = ['L0-advisory', 'L1-supervised', 'L2-batched', 'L3-supervised-autonomy', 'L4-full-autonomy'];
    for (const cert of this.certificates.values()) {
      if (cert.agentId !== agentId) continue;
      if (cert.expiresAtMs < nowMs) continue;
      if (cert.scope.includes('*') || cert.scope.includes(toolScope)) {
        if (order.indexOf(cert.level) > order.indexOf(best)) best = cert.level;
      }
    }
    return best;
  }

  /** Downgrade a planned action to what the certificate actually allows. */
  enforce(agentId: string, toolScope: string, wanted: AutonomyLevel, nowMs: number): AutonomyLevel {
    const effective = this.effectiveLevel(agentId, toolScope, nowMs);
    const order: AutonomyLevel[] = ['L0-advisory', 'L1-supervised', 'L2-batched', 'L3-supervised-autonomy', 'L4-full-autonomy'];
    return order.indexOf(effective) <= order.indexOf(wanted) ? effective : wanted;
  }

  listForAgent(agentId: string): readonly AutonomyCertificate[] {
    return [...this.certificates.values()].filter((c) => c.agentId === agentId);
  }
}

// ---------------------------------------------------------------------------
// The proactive engine
// ---------------------------------------------------------------------------

export interface ProactiveEngineConfig {
  /** Min seconds between proactive executions per tenant. */
  minIntervalMs: number;
  /** Max proactive executions per rolling hour. */
  maxPerHour: number;
  /** Score threshold below which predictions are dropped silently. */
  minPredictionScore: number;
  /** Require fresh human session for L3+ actions. */
  requireFreshSessionForL3: boolean;
}

const DEFAULT_PROACTIVE_CONFIG: ProactiveEngineConfig = {
  minIntervalMs: 5 * 60 * 1000,
  maxPerHour: 6,
  minPredictionScore: 0.35,
  requireFreshSessionForL3: true,
};

export interface ProactiveOutcome {
  prediction: AnticipatedNeed;
  judgement: ProactiveJudgement;
  executed: boolean;
  autonomyGranted: AutonomyLevel;
  observation: Observation | null;
}

/**
 * The proactive engine. Host applications feed signals; the engine runs
 * the pipeline during idle windows or trigger events and executes accepted
 * needs through the standard orchestrator callback.
 */
export class ProactiveEngine {
  private readonly perception: PerceptionBuffer;
  private readonly anticipation: AnticipationModel;
  private readonly rewardModel: ProactiveRewardModel;
  private readonly autonomy: AutonomyAuthority;
  private readonly audit: AuditLog;
  private readonly config: ProactiveEngineConfig;
  private weights: AnticipationWeights;
  private readonly executionHistory: Array<{ atMs: number; tenantId: string }> = [];
  private readonly outcomes: ProactiveOutcome[] = [];

  /** The executor callback — must route through the Orchestrator. */
  private readonly executeNeed: (need: AnticipatedNeed, autonomy: AutonomyLevel, principal: HumanPrincipal) => Promise<Observation>;

  constructor(args: {
    perception?: PerceptionBuffer;
    anticipation?: AnticipationModel;
    rewardModel?: ProactiveRewardModel;
    autonomy: AutonomyAuthority;
    audit: AuditLog;
    config?: Partial<ProactiveEngineConfig>;
    weights?: AnticipationWeights;
    executeNeed: (need: AnticipatedNeed, autonomy: AutonomyLevel, principal: HumanPrincipal) => Promise<Observation>;
  }) {
    this.perception = args.perception ?? new PerceptionBuffer();
    this.anticipation = args.anticipation ?? new RuleBasedAnticipation();
    this.rewardModel = args.rewardModel ?? new ProactiveRewardModel();
    this.autonomy = args.autonomy;
    this.audit = args.audit;
    this.config = { ...DEFAULT_PROACTIVE_CONFIG, ...args.config };
    this.weights = args.weights ?? { ...INITIAL_WEIGHTS, kindWeights: { ...INITIAL_WEIGHTS.kindWeights }, objectiveTemplates: {} };
    this.executeNeed = args.executeNeed;
  }

  /** Feed a signal (host adapters: calendar, ITSM, ERP, screen, sensors). */
  observe(signal: ProactiveSignal): boolean {
    return this.perception.ingest(signal);
  }

  /**
   * Run one anticipation cycle (call on idle windows / cron / events).
   * Returns the outcomes for monitoring; each accepted need was executed.
   */
  async cycle(tenantId: string, principal: HumanPrincipal, nowMs = Date.now()): Promise<readonly ProactiveOutcome[]> {
    const recentExecutions = this.executionHistory.filter((h) => h.tenantId === tenantId && nowMs - h.atMs < 3_600_000);
    if (recentExecutions.length >= this.config.maxPerHour) {
      return [];
    }
    const lastForTenant = [...this.executionHistory].reverse().find((h) => h.tenantId === tenantId);
    if (lastForTenant && nowMs - lastForTenant.atMs < this.config.minIntervalMs) {
      return [];
    }

    const signals = this.perception.snapshot(nowMs).filter((s) => s.tenantId === tenantId);
    const needs = (await this.anticipation.predict(signals, this.weights))
      .filter((n) => n.predictedScore >= this.config.minPredictionScore);
    const results: ProactiveOutcome[] = [];
    // Budget for this cycle: whatever the hourly window still allows.
    const remainingBudget = Math.max(0, this.config.maxPerHour - recentExecutions.length);

    for (const need of needs.slice(0, remainingBudget)) {
      // Reward model judgment (simulated human).
      const features = featuresFor(need, this.weights, true);
      const judgement = this.rewardModel.judge(need, features);

      // Autonomy enforcement (certificate downgrade path).
      const granted = this.autonomy.enforce(principal.subjectId, need.objective, need.autonomyLevel, nowMs);

      // L0 never executes: propose only.
      const executable = judgement.accepted && granted !== 'L0-advisory';

      this.audit.append({
        tenantId,
        initiatingSubjectId: principal.subjectId,
        agentId: 'proactive-engine',
        category: 'proactive',
        action: 'prediction.judged',
        details: {
          predictionId: need.predictionId,
          objective: need.objective,
          predictedScore: need.predictedScore,
          rewardScore: judgement.rewardScore,
          accepted: judgement.accepted,
          autonomyWanted: need.autonomyLevel,
          autonomyGranted: granted,
          executed: executable,
          evidenceSignals: need.evidenceSignalIds.length,
        },
        policyDecisionId: null,
        outcome: executable ? 'success' : 'denied',
      });

      if (executable) {
        const observation = await this.executeNeed(need, granted, principal);
        this.executionHistory.push({ atMs: nowMs, tenantId });
        this.learn(need, observation);
        results.push({ prediction: need, judgement, executed: true, autonomyGranted: granted, observation });
      } else {
        results.push({ prediction: need, judgement, executed: false, autonomyGranted: granted, observation: null });
      }
    }

    this.weights.totalPredictions += needs.length;
    this.outcomes.push(...results);
    return results;
  }

  /** Outcome learning: adjust template stats so the reward model improves. */
  private learn(need: AnticipatedNeed, observation: Observation): void {
    const key = normalizeTemplate(need.objective);
    const stats = this.weights.objectiveTemplates[key] ?? { accepted: 0, rejected: 0 };
    if (observation.status === 'success') stats.accepted += 1;
    else stats.rejected += 1;
    this.weights.objectiveTemplates[key] = stats;
  }

  /** Register a human override of a past judgement (feedback loop). */
  overrideHuman(predictionId: string, override: 'confirm' | 'reject'): void {
    for (const outcome of this.outcomes) {
      if (outcome.prediction.predictionId === predictionId) {
        outcome.judgement = { ...outcome.judgement, humanOverride: override, accepted: override === 'confirm' };
        const key = normalizeTemplate(outcome.prediction.objective);
        const stats = this.weights.objectiveTemplates[key] ?? { accepted: 0, rejected: 0 };
        if (override === 'confirm') stats.accepted += 1;
        else stats.rejected += 1;
        this.weights.objectiveTemplates[key] = stats;
      }
    }
  }

  /** Recent outcomes (monitoring console). */
  recentOutcomes(limit = 20): readonly ProactiveOutcome[] {
    return this.outcomes.slice(-limit);
  }

  /** Current learned weights (model export for governance review). */
  currentWeights(): Readonly<AnticipationWeights> {
    return this.weights;
  }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function hashPayload(kind: ProactiveSignalKind, payload: Readonly<Record<string, unknown>>): string {
  const keys = Object.keys(payload).sort();
  const canonical = keys.map((k) => `${k}=${JSON.stringify(payload[k])}`).join('&');
  // Hash the full canonical form: values MUST participate, otherwise
  // distinct payloads of equal shape would falsely dedupe.
  return sha256Hex(`${kind}:${canonical}`);
}

/** Normalize an objective into a learnable template key. */
export function normalizeTemplate(objective: string): string {
  const words = objective
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3 && !STOPWORDS.has(w));
  return words.slice(0, 4).join('-');
}

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'next', 'draft', 'prepare', 'produce', 'review', 'using', 'your']);
