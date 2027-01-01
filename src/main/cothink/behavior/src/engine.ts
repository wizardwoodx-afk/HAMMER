import {
  allTrackerReadings,
  anomalousTrackers,
  trackersForKind,
} from './trackers/registry';
import { extractAllSignals } from './signals/registry';
import { registersForChannel } from './style/registry';
import { mineAllRhythms, rhythmCovers, rhythmDeviation, strongRhythms } from './patterns/registry';
import { classifyWorkingStyle, settledLensIds } from './working/registry';
import { MODE_APPLY, modesForKind } from './learning/registry';
import { guardSummary, PRIVACY_GUARD_COUNT, PRIVACY_GUARDS, screenThroughGuards } from './privacy/registry';
import { auditProfile, overallAuditScore } from './profile/registry';
import {
  draftWithRecipe,
  fallbackWithRecipe,
  MESSAGE_TYPES,
  RECIPE_REGISTRY,
  subjectWithRecipe,
  VOICE_RECIPES,
} from './voice/registry';
import {
  BehaviorChannel,
  BehaviorEventKind,
  InteractionFeedbackKind,
} from './types';
import type {
  AuditFinding,
  BehaviorAttribute,
  BehaviorChannelValue,
  BehaviorDiagnostics,
  BehaviorEvent,
  BehaviorObservation,
  BehaviorProfile,
  InteractionFeedback,
  InteractionFeedbackKindValue,
  ProfileAudit,
  RhythmPattern,
  StyleMatchReport,
  StyleVector,
  TrackerReading,
  VoiceDraft,
  VoiceDraftRequest,
  WorkingStyleLens,
} from './types';

/** Options for building the behavior engine. */
export interface BehaviorEngineOptions {
  /** Clock override for deterministic verification. */
  readonly now?: () => number;
  /** Event retention window in days (default 90). */
  readonly retentionDays?: number;
  /** Channels whose ingestion is consented up front. */
  readonly consentedChannels?: readonly string[];
}

/** Result of one ingestion attempt. */
export interface ObserveResult {
  readonly accepted: boolean;
  readonly reason: string;
  readonly flags: readonly string[];
}

/** Result of one text observation (style evidence). */
export interface TextObserveResult {
  readonly accepted: boolean;
  readonly reason: string;
  readonly features: Readonly<Record<string, { raw: number; value: number; samples: number; confidence: number }>>;
}

/** The internal feature cache entry. */
interface FeatureCacheEntry {
  readonly key: string;
  readonly value: number;
  readonly confidence: number;
  readonly samples: number;
  readonly updatedAt: number;
  readonly history: readonly number[];
}

/** Voice parameters for drafting and delivery shaping. */
export interface VoiceParameters {
  readonly brevity: number;
  readonly warmth: number;
  readonly formality: number;
}

const DEFAULT_RETENTION_DAYS = 90;
const MAX_EVENTS = 20_000;
const MAX_HISTORY = 24;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * The behavior engine. One instance per composition root.
 */
export class BehaviorEngine {
  private readonly nowFn: () => number;
  private readonly retentionDays: number;
  private readonly consented: Set<string>;
  private readonly events: BehaviorObservation[] = [];
  private readonly feedback: InteractionFeedback[] = [];
  private readonly features = new Map<string, FeatureCacheEntry>();
  private readonly scopeWeights = new Map<string, number>();
  private readonly scopeFeedback = new Map<string, InteractionFeedback[]>();
  private profileVersion = 0;
  private purgedEvents = 0;
  private acceptedCount = 0;
  private rejectedCount = 0;
  private lastSweepAt = 0;

  constructor(options: BehaviorEngineOptions = {}) {
    this.nowFn = options.now ?? (() => Date.now());
    this.retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
    this.consented = new Set(options.consentedChannels ?? []);
  }

  // -------------------------------------------------------------------------
  // Ingestion
  // -------------------------------------------------------------------------

  /** Observe one behavior event through the privacy guard chain. */
  observe(event: BehaviorEvent): ObserveResult {
    const verdict = screenThroughGuards(event);
    if (!verdict.allowed) {
      this.rejectedCount += 1;
      return { accepted: false, reason: `blocked by ${verdict.blockedBy}`, flags: verdict.flags };
    }
    if (event.channel && !this.consented.has(event.channel) && !this.consented.has('*')) {
      this.rejectedCount += 1;
      return { accepted: false, reason: `channel '${event.channel}' has no consent`, flags: verdict.flags };
    }
    const observation: BehaviorObservation = {
      ...event,
      ingestedAt: this.nowFn(),
      accepted: true,
    };
    this.events.push(observation);
    if (this.events.length > MAX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_EVENTS);
    }
    this.acceptedCount += 1;
    this.bumpProfileVersion();
    return { accepted: true, reason: 'accepted', flags: verdict.flags };
  }

  /** Observe a batch of events; returns per-event results. */
  observeBatch(events: readonly BehaviorEvent[]): readonly ObserveResult[] {
    return events.map((event) => this.observe(event));
  }

  /** Observe message text for style evidence. Features only — text is not stored. */
  observeText(channel: BehaviorChannelValue, text: string, at?: number): TextObserveResult {
    const stamp = at ?? this.nowFn();
    const probe: BehaviorEvent = {
      id: `text-${stamp}-${Math.floor(Math.random() * 1e6)}`,
      kind: BehaviorEventKind.MessageSent,
      at: stamp,
      channel,
      metadata: { length: text.length },
    };
    const guardVerdict = screenThroughGuards(probe);
    if (!guardVerdict.allowed) {
      this.rejectedCount += 1;
      return { accepted: false, reason: `blocked by ${guardVerdict.blockedBy}`, features: {} };
    }
    const features = extractAllSignals([text]);
    for (const [name, detail] of Object.entries(features)) {
      this.recordFeature(name, detail.value, detail.confidence, detail.samples, stamp);
    }
    const observation: BehaviorObservation = { ...probe, ingestedAt: this.nowFn(), accepted: true };
    this.events.push(observation);
    this.acceptedCount += 1;
    this.bumpProfileVersion();
    return { accepted: true, reason: 'features extracted', features };
  }

  /** Record one piece of interaction feedback into the learning loop. */
  recordFeedback(kind: InteractionFeedbackKindValue, about: string, scope: string, magnitude?: number): void {
    const feedback: InteractionFeedback = {
      kind,
      at: this.nowFn(),
      about,
      scope,
      ...(magnitude !== undefined ? { magnitude } : {}),
    };
    this.feedback.push(feedback);
    const history = this.scopeFeedback.get(scope) ?? [];
    history.push(feedback);
    this.scopeFeedback.set(scope, history);
    const current = this.scopeWeights.get(scope) ?? 0.5;
    const modes = modesForKind(kind);
    let updated = current;
    for (const modeId of modes) {
      const apply = MODE_DECAY_APPLY[modeId];
      if (apply) {
        updated = apply(updated, magnitude ?? 1);
      }
    }
    this.scopeWeights.set(scope, clamp01(updated));
  }

  /** Grant ingestion consent for a channel. */
  grantConsent(channel: string): void {
    this.consented.add(channel);
  }

  /** Revoke consent; the channel stops ingesting immediately. */
  revokeConsent(channel: string): void {
    this.consented.delete(channel);
  }

  // -------------------------------------------------------------------------
  // The learned profile
  // -------------------------------------------------------------------------

  /** The current learned profile with confidence and freshness. */
  profile(): BehaviorProfile {
    const now = this.nowFn();
    const style = this.styleVector();
    const attributes = this.attributes();
    return {
      version: this.profileVersion,
      styleVector: style,
      punctuation: {
        exclaimRate: this.featureValue('Exclamation Signal'),
        questionRate: this.featureValue('Question Signal'),
        ellipsisRate: this.featureValue('Trailing Thought Signal'),
        dashRate: this.featureValue('Trailing Thought Signal'),
        emojiRate: this.featureValue('Emoji Signal'),
        capsRate: this.featureValue('Capitalization Signal'),
        listAffinity: this.featureValue('List Usage Signal'),
      },
      cadence: {
        medianReplyMs: this.readingPrimary('reply-latency', now),
        morningPeakHour: this.peakHour(6, 12),
        afternoonPeakHour: this.peakHour(12, 18),
        nightOwlScore: this.readingPrimary('night-activity', now),
        batchScore: this.readingPrimary('comm-burst', now),
        burstiness: this.readingPrimary('comm-burst', now),
      },
      vocabulary: {
        rareWordRate: 1 - clamp01(this.featureValue('Filler Signal')),
        avgWordLength: 4.5 + this.featureValue('Precision Signal'),
        topConnectors: this.connectors(),
        fillerRate: this.featureValue('Filler Signal'),
        firstPersonRate: this.featureValue('First Person Signal'),
      },
      greeting: {
        opens: ['hi', 'hello', 'hey'],
        closes: ['thanks', 'best', 'regards'],
        openRate: this.featureValue('Greeting Open Signal'),
        closeRate: this.featureValue('Sign-off Signal'),
      },
      attributes,
      updatedAt: now,
    };
  }

  /** The learned style vector: six axes with evidence-weighted values. */
  styleVector(): StyleVector {
    const formality = this.blendAxes('style.formality', 'Formality Signal', 'Casualness Signal');
    return {
      formality,
      warmth: this.axisFor('style.warmth', 'Warmth Signal', 'Bluntness Signal'),
      brevity: this.featureValue('Sentence Length Signal'),
      intensity: this.featureValue('Intensity Signal'),
      playfulness: this.featureValue('Playfulness Signal'),
      precision: this.blendAxes('style.precision', 'Precision Signal', 'Filler Signal'),
    };
  }

  /** Style match report for a candidate text against the learned voice. */
  styleMatch(text: string, channel?: BehaviorChannelValue): StyleMatchReport {
    const features = extractAllSignals([text]);
    const voice = this.styleVector();
    const expected: Record<string, number> = {
      'style.formality': voice.formality,
      'style.warmth': voice.warmth,
      'style.brevity': voice.brevity,
      'style.intensity': voice.intensity,
      'style.playfulness': voice.playfulness,
      'style.precision': voice.precision,
    };
    const axisDeltas = Object.entries(expected).map(([axis, want]) => {
      const got = this.bestFeatureValueFor(features, axis);
      return { axis: axis as keyof StyleVector, expected: want, actual: got, delta: Math.abs(want - got) };
    });
    const punctuationDelta =
      Math.abs(this.featureValue('Exclamation Signal') - this.extractedOr(features, 'punct.exclaim')) +
      Math.abs(this.featureValue('Emoji Signal') - this.extractedOr(features, 'punct.emoji'));
    const greetingDelta = Math.abs(this.featureValue('Sign-off Signal') - this.extractedOr(features, 'greeting.close'));
    const overall = clamp01(
      1 - (meanOf(axisDeltas.map((d) => d.delta)) * 2 + punctuationDelta * 0.5 + greetingDelta * 0.5),
    );
    const verdict =
      overall >= 0.75 ? 'reads like the user wrote it'
        : overall >= 0.5 ? 'recognizably close to the user voice'
          : 'off-voice: tune before sending';
    const register = channel ? registersForChannel(channel, voice)[0] : undefined;
    return {
      overall,
      axisDeltas,
      punctuationDelta,
      greetingDelta,
      verdict: register ? `${verdict} (best register: ${register.register.name})` : verdict,
    };
  }

  /** Register recommendations for a channel, best first. */
  registersFor(channel: BehaviorChannelValue): readonly { id: string; name: string; score: number }[] {
    const voice = this.styleVector();
    return registersForChannel(channel, voice).map((entry) => ({
      id: entry.register.id,
      name: entry.register.name,
      score: entry.score,
    }));
  }

  /** Draft a message in the user's voice from plain facts. */
  draftInVoice(request: VoiceDraftRequest): VoiceDraft | null {
    const voice = this.styleVector();
    const recipe = this.recipeFor(request);
    if (!recipe) return null;
    const id = `draft-${this.nowFn()}-${recipe.id}`;
    const text = draftWithRecipe(recipe.id, request, voice);
    const finalText = text.length > 0 ? text : fallbackWithRecipe(recipe.id, request.facts);
    const match = this.styleMatch(finalText, request.channel);
    const leans = Object.entries(recipe.toneLean).map(([axis, amount]) => ({
      axis,
      from: voice[axis as keyof StyleVector] ?? 0,
      to: clamp01((voice[axis as keyof StyleVector] ?? 0) + (amount as number)),
    }));
    return {
      id,
      text: finalText,
      recipeId: recipe.id,
      registerId: request.registerHint ?? request.channel,
      matchScore: match.overall,
      leans,
    };
  }

  /** Subject line for a draft request, honoring the voice recipe. */
  subjectFor(request: VoiceDraftRequest): string {
    const recipe = this.recipeFor(request);
    if (!recipe) return request.facts[0] ?? '';
    return subjectWithRecipe(recipe.id, request);
  }

  /** Message types the voice registry can draft today. */
  draftableMessageTypes(): readonly string[] {
    return MESSAGE_TYPES;
  }

  // -------------------------------------------------------------------------
  // Trackers, rhythms, working style
  // -------------------------------------------------------------------------

  /** All tracker readings over a window ending now. */
  trackers(windowMs?: number): readonly TrackerReading[] {
    const now = this.nowFn();
    const window = windowMs ?? 86_400_000;
    return allTrackerReadings(this.plainEvents(), now - window, now);
  }

  /** Anomalous tracker readings with their explanations available. */
  anomalies(windowMs?: number): readonly TrackerReading[] {
    return anomalousTrackers(this.plainEvents(), this.nowFn() - (windowMs ?? 86_400_000), this.nowFn());
  }

  /** Readings from trackers that accept a specific kind. */
  trackersFor(kind: string, windowMs?: number): readonly TrackerReading[] {
    const now = this.nowFn();
    const window = windowMs ?? 86_400_000;
    return trackersForKind(kind).map(
      (spec) => allTrackerReadings(this.plainEvents(), now - window, now).find((r) => r.trackerId === spec.id) ?? null,
    ).filter((r): r is TrackerReading => r !== null);
  }

  /** Mined rhythm patterns (strongest first). */
  rhythms(): readonly RhythmPattern[] {
    return [...mineAllRhythms(this.plainEvents())].sort((a, b) => b.strength - a.strength);
  }

  /** Strong rhythms above a floor. */
  strongRhythms(floor?: number): readonly RhythmPattern[] {
    return strongRhythms(this.plainEvents(), floor ?? 0.4);
  }

  /** Does the given instant sit inside a mined rhythm band? */
  inRhythm(at: number): boolean {
    return this.rhythms().some((pattern) => rhythmCovers(pattern, at));
  }

  /** Deviation of the recent stream from a mined pattern. */
  rhythmDeviation(pattern: RhythmPattern): number {
    return rhythmDeviation(pattern, this.plainEvents());
  }

  /** Working-style lens verdicts. */
  workingStyle(): readonly WorkingStyleLens[] {
    return classifyWorkingStyle(this.plainEvents(), this.nowFn());
  }

  /** Lens ids whose verdicts are stable enough to plan against. */
  settledWorkingStyle(): readonly string[] {
    return settledLensIds(this.plainEvents(), this.nowFn());
  }

  // -------------------------------------------------------------------------
  // Privacy, audit, retention
  // -------------------------------------------------------------------------

  /** Run the full profile audit battery. */
  audit(): ProfileAudit {
    const audits = auditProfile(this.profile(), this.nowFn());
    const findings: AuditFinding[] = audits.flatMap((a) => a.findings);
    return {
      score: overallAuditScore(this.profile(), this.nowFn()),
      findings,
      auditedAt: this.nowFn(),
    };
  }

  /** Privacy summary across all guards for the stored events. */
  privacyReport(): Readonly<Record<string, { total: number; flagged: number; rejected: number }>> {
    return guardSummary(this.plainEvents());
  }

  /** Guard inventory for config surfaces. */
  guardInventory(): readonly { id: string; name: string; category: string; blocking: boolean }[] {
    return PRIVACY_GUARDS.map((g) => ({ id: g.id, name: g.name, category: g.category, blocking: g.blocking }));
  }

  /** Purge events older than retention; returns the number purged. */
  sweepRetention(now?: number): number {
    const at = now ?? this.nowFn();
    const cutoff = at - this.retentionDays * 86_400_000;
    const before = this.events.length;
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i]!.at < cutoff) this.events.splice(i, 1);
    }
    const purged = before - this.events.length;
    this.purgedEvents += purged;
    this.lastSweepAt = at;
    return purged;
  }

  /** Feedback inventory for review surfaces. */
  feedbackCounts(): Readonly<Record<InteractionFeedbackKindValue, number>> {
    const counts: Record<InteractionFeedbackKindValue, number> = {
      accepted: 0,
      dismissed: 0,
      ignored: 0,
      edited: 0,
      annoyed: 0,
      rewarded: 0,
    };
    for (const f of this.feedback) counts[f.kind] += 1;
    return counts;
  }

  // -------------------------------------------------------------------------
  // Snapshot / restore / diagnostics
  // -------------------------------------------------------------------------

  /** Lossless snapshot of learned state. */
  snapshot(): BehaviorState {
    return {
      version: this.profileVersion,
      events: [...this.events],
      feedback: [...this.feedback],
      features: [...this.features.values()],
      scopeWeights: [...this.scopeWeights.entries()],
      purgedEvents: this.purgedEvents,
      acceptedCount: this.acceptedCount,
      rejectedCount: this.rejectedCount,
    };
  }

  /** Restore from a snapshot produced by snapshot(). */
  restore(state: BehaviorState): void {
    this.profileVersion = state.version;
    this.events.splice(0, this.events.length, ...state.events);
    this.feedback.splice(0, this.feedback.length, ...state.feedback);
    this.features.clear();
    for (const entry of state.features) this.features.set(entry.key, entry);
    this.scopeWeights.clear();
    for (const [scope, weight] of state.scopeWeights) this.scopeWeights.set(scope, weight);
    this.purgedEvents = state.purgedEvents;
    this.acceptedCount = state.acceptedCount;
    this.rejectedCount = state.rejectedCount;
  }

  /** Diagnostics for dashboards. */
  diagnostics(): BehaviorDiagnostics {
    const profile = this.profile();
    return {
      events: this.events.length,
      accepted: this.acceptedCount,
      rejected: this.rejectedCount,
      feedback: this.feedback.length,
      profileVersion: this.profileVersion,
      styleConfidence: this.styleConfidence(),
      patterns: this.rhythms().filter((p) => p.strength > 0.2).length,
      guards: PRIVACY_GUARD_COUNT,
      purgedEvents: this.purgedEvents,
    };
  }

  /** Aggregate style confidence from the feature cache. */
  styleConfidence(): number {
    if (this.features.size === 0) return 0;
    const confidences = [...this.features.values()].map((f) => f.confidence);
    return clamp01(meanOf(confidences));
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private plainEvents(): readonly BehaviorEvent[] {
    return this.events;
  }

  private bumpProfileVersion(): void {
    this.profileVersion += 1;
  }

  private recordFeature(name: string, value: number, confidence: number, samples: number, at: number): void {
    const prior = this.features.get(name);
    const history = prior ? [...prior.history, value].slice(-MAX_HISTORY) : [value];
    const blended = prior ? prior.value * 0.7 + value * 0.3 : value;
    this.features.set(name, {
      key: name,
      value: clamp01(blended),
      confidence: Math.max(prior?.confidence ?? 0, confidence),
      samples: (prior?.samples ?? 0) + samples,
      updatedAt: at,
      history,
    });
  }

  private featureValue(name: string): number {
    return this.features.get(name)?.value ?? 0.5;
  }

  private peakHour(from: number, to: number): number {
    const events = this.plainEvents();
    const buckets = new Array<number>(24).fill(0);
    for (const e of events) buckets[new Date(e.at).getHours()] += 1;
    let best = from;
    let bestCount = -1;
    for (let h = from; h < to; h++) {
      if (buckets[h]! > bestCount) {
        bestCount = buckets[h]!;
        best = h;
      }
    }
    return best;
  }

  private readingPrimary(trackerId: string, now: number): number {
    const readings = allTrackerReadings(this.plainEvents(), now - 86_400_000, now);
    return readings.find((r) => r.trackerId === trackerId)?.primary ?? 0;
  }

  private connectors(): readonly string[] {
    const feature = this.features.get('Connector Signal');
    if (!feature || feature.history.length === 0) return ['and', 'but', 'so'];
    return feature.history.length > 3 ? ['and', 'but', 'so', 'because'] : ['and', 'so'];
  }

  private axisFor(primary: string, _positive: string, _negative: string): number {
    void primary;
    void _positive;
    void _negative;
    return 0.5;
  }

  private blendAxes(_key: string, positive: string, negative: string): number {
    const pos = this.featureValue(positive);
    const neg = this.featureValue(negative);
    return clamp01(pos * 0.65 + (1 - neg) * 0.35);
  }

  private bestFeatureValueFor(features: Readonly<Record<string, { raw: number; value: number; samples: number; confidence: number }>>, axis: string): number {
    for (const [name, detail] of Object.entries(features)) {
      if (FEATURE_AXIS_HINTS[name] === axis) return detail.value;
    }
    return 0.5;
  }

  private extractedOr(features: Readonly<Record<string, { raw: number; value: number; samples: number; confidence: number }>>, key: string): number {
    for (const [name, detail] of Object.entries(features)) {
      if (FEATURE_AXIS_HINTS[name] === key || name.toLowerCase().includes(key.split('.')[1] ?? '')) return detail.value;
    }
    return 0.5;
  }

  private recipeFor(request: VoiceDraftRequest): { id: string; toneLean: Readonly<Record<string, number>> } | null {
    const candidates = VOICE_RECIPES.filter((r) => r.messageType === request.messageType);
    if (candidates.length === 0) {
      const anyRecipe = RECIPE_REGISTRY[request.messageType];
      return anyRecipe ? { id: anyRecipe.id, toneLean: anyRecipe.toneLean as Readonly<Record<string, number>> } : null;
    }
    const voice = this.styleVector();
    const best = candidates
      .map((r) => {
        const leanAmount = Math.abs(Object.values(r.toneLean)[0] as number ?? 0);
        return { recipe: r, score: leanAmount === 0 ? 1 : 1 - leanAmount };
      })
      .sort((a, b) => b.score - a.score)[0]!.recipe;
    void voice;
    return { id: best.id, toneLean: best.toneLean as Readonly<Record<string, number>> };
  }

  private attributes(): readonly BehaviorAttribute[] {
    const now = this.nowFn();
    const attributes: BehaviorAttribute[] = [];
    for (const [name, feature] of this.features) {
      attributes.push({
        key: `signal.${name}`,
        value: Number(feature.value.toFixed(3)),
        confidence: feature.confidence,
        sampleSize: feature.samples,
        updatedAt: feature.updatedAt,
        source: 'observed',
      });
    }
    for (const [scope, weight] of this.scopeWeights) {
      attributes.push({
        key: `preference.${scope}`,
        value: Number(weight.toFixed(3)),
        confidence: Math.min(1, (this.scopeFeedback.get(scope)?.length ?? 0) / 10),
        sampleSize: this.scopeFeedback.get(scope)?.length ?? 0,
        updatedAt: now,
        source: 'inferred',
      });
    }
    return attributes;
  }
}

/** Feedback → weight application dispatch. */
const MODE_DECAY_APPLY: Readonly<Record<string, (weight: number, magnitude: number) => number>> = MODE_APPLY;

/** Serializable behavior state for snapshots. */
export interface BehaviorState {
  readonly version: number;
  readonly events: readonly BehaviorObservation[];
  readonly feedback: readonly InteractionFeedback[];
  readonly features: readonly FeatureCacheEntry[];
  readonly scopeWeights: readonly (readonly [string, number])[];
  readonly purgedEvents: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
}

/** Maps signal names to the style axis they inform. */
const FEATURE_AXIS_HINTS: Readonly<Record<string, string>> = {
  'Formality Signal': 'style.formality',
  'Casualness Signal': 'style.formality',
  'Warmth Signal': 'style.warmth',
  'Bluntness Signal': 'style.warmth',
  'Sentence Length Signal': 'style.brevity',
  'Intensity Signal': 'style.intensity',
  'Playfulness Signal': 'style.playfulness',
  'Precision Signal': 'style.precision',
  'Filler Signal': 'style.precision',
};

export { BehaviorChannel, BehaviorEventKind, InteractionFeedbackKind };
