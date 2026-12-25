/**
 * Anomaly wall: sixteen detectors over one runtime event stream.
 *
 * Each detector watches a different shape - volume, timing, novelty, order,
 * failures, spend, payload size - and returns a bounded reading. Detectors are
 * stateful but deterministic: they read only the events handed to them, never
 * the clock, so a replayed stream produces identical readings.
 *
 * Bands: quiet below the elevated line, elevated up to the loud line, loud
 * above. A loud reading means "hold downstream actions until a person looks",
 * not "block" - the permit ladder and the fences make the blocking decisions.
 */

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

export type AnomalyBand = "quiet" | "elevated" | "loud";

/** One observed runtime event the detectors watch. */
export interface AnomalyEvent {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly tool: string;
  readonly magnitude: number;
  readonly ok: boolean;
  readonly session?: string;
  readonly location?: string;
  readonly payloadBytes?: number;
  readonly sequence?: number;
}

/** A detector's reading for one event. */
export interface AnomalyReading {
  readonly detectorId: string;
  readonly score: number;
  readonly band: AnomalyBand;
  readonly note: string;
  readonly at: number;
}

/** Detector configuration for one signal class. */
export interface DetectorSpec {
  readonly id: string;
  readonly name: string;
  readonly signalClass: string;
  readonly description: string;
  readonly windowSize: number;
}

/** The contract every detector implements. */
export interface Detector {
  readonly id: string;
  readonly signalClass: string;
  observe(event: AnomalyEvent): AnomalyReading;
  reset(): void;
}

/* ------------------------------------------------------------------ *
 * Shared scoring helpers
 * ------------------------------------------------------------------ */

const ELEVATED = 0.45;
const LOUD = 0.8;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function bandOf(score: number): AnomalyBand {
  if (score >= LOUD) return "loud";
  if (score >= ELEVATED) return "elevated";
  return "quiet";
}

function reading(detectorId: string, rawScore: number, note: string, at: number): AnomalyReading {
  const score = round2(clamp01(rawScore));
  return { detectorId, score, band: bandOf(score), note, at };
}

function noteFor(name: string, band: AnomalyBand, score: number): string {
  if (band === "loud") return `${name} at ${score.toFixed(2)}; hold downstream actions until a person glances.`;
  if (band === "elevated") return `${name} elevated at ${score.toFixed(2)}; record and continue.`;
  return `${name} quiet; nothing to do.`;
}

/** Mean and population spread of a window. */
function meanSpread(window: readonly number[]): { mean: number; spread: number } {
  if (window.length === 0) return { mean: 0, spread: 0 };
  const mean = window.reduce((sum, value) => sum + value, 0) / window.length;
  const spread = Math.sqrt(window.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / window.length);
  return { mean, spread };
}

/* ------------------------------------------------------------------ *
 * The sixteen detectors
 * ------------------------------------------------------------------ */

/** Many events inside a short window. */
export class BurstVolumeDetector implements Detector {
  readonly id = "burst-volume";
  readonly signalClass = "volume";
  private readonly window: number[] = [];
  private static readonly WINDOW_MS = 60_000;
  private static readonly MAX_PER_WINDOW = 12;

  observe(event: AnomalyEvent): AnomalyReading {
    this.window.push(event.at);
    const cutoff = event.at - BurstVolumeDetector.WINDOW_MS;
    while (this.window.length > 0 && this.window[0]! < cutoff) this.window.shift();
    const score = this.window.length / BurstVolumeDetector.MAX_PER_WINDOW;
    const band = bandOf(round2(clamp01(score)));
    return reading(this.id, score, noteFor("Burst volume", band, round2(clamp01(score))), event.at);
  }

  reset(): void {
    this.window.length = 0;
  }
}

/** Activity outside the operator's working hours (UTC clock, deterministic). */
export class OddHoursDetector implements Detector {
  readonly id = "odd-hours";
  readonly signalClass = "time";
  private startHour: number;
  private endHour: number;

  constructor(startHour = 8, endHour = 19) {
    this.startHour = startHour;
    this.endHour = endHour;
  }  observe(event: AnomalyEvent): AnomalyReading {
    const date = new Date(event.at);
    const hour = date.getUTCHours() + date.getUTCMinutes() / 60;
    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
    let score = 0;
    if (hour < this.startHour || hour >= this.endHour) score = 0.55;
    if (hour < 5) score = 0.9;
    if (weekend && score > 0) score = Math.min(1, score + 0.2);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Odd hours", band, round2(score)), event.at);
  }

  reset(): void {
    // Stateless beyond configuration.
  }
}

/** The first sighting of a tool, a kind, or a pair. */
export class FirstUseDetector implements Detector {
  readonly id = "first-use";
  readonly signalClass = "novelty";
  private readonly tools = new Set<string>();
  private readonly kinds = new Set<string>();
  private readonly pairs = new Set<string>();

  observe(event: AnomalyEvent): AnomalyReading {
    const pair = `${event.tool}|${event.kind}`;
    let score = 0;
    if (!this.pairs.has(pair)) score += 0.55;
    if (!this.tools.has(event.tool)) score += 0.2;
    if (!this.kinds.has(event.kind)) score += 0.1;
    this.pairs.add(pair);
    this.tools.add(event.tool);
    this.kinds.add(event.kind);
    const band = bandOf(round2(clamp01(score)));
    return reading(this.id, score, noteFor("First use", band, round2(clamp01(score))), event.at);
  }

  reset(): void {
    this.tools.clear();
    this.kinds.clear();
    this.pairs.clear();
  }
}

/** The working set of tools widening beyond its usual shape. */
export class ScopeCreepDetector implements Detector {
  readonly id = "scope-creep";
  readonly signalClass = "breadth";
  private readonly window: string[] = [];
  private readonly everSeen = new Set<string>();
  private static readonly WINDOW_SIZE = 20;
  private static readonly EXPECTED_DISTINCT = 5;

  observe(event: AnomalyEvent): AnomalyReading {
    this.window.push(event.tool);
    if (this.window.length > ScopeCreepDetector.WINDOW_SIZE) this.window.shift();
    const distinct = new Set(this.window).size;
    let score = clamp01((distinct - ScopeCreepDetector.EXPECTED_DISTINCT) / 10);
    if (!this.everSeen.has(event.tool)) score += 0.2;
    this.everSeen.add(event.tool);
    const band = bandOf(round2(clamp01(score)));
    return reading(this.id, score, noteFor("Scope creep", band, round2(clamp01(score))), event.at);
  }

  reset(): void {
    this.window.length = 0;
    this.everSeen.clear();
  }
}

/** A run of failures in a row. */
export class RepeatFailuresDetector implements Detector {
  readonly id = "repeat-failures";
  readonly signalClass = "failure";
  private streak = 0;

  observe(event: AnomalyEvent): AnomalyReading {
    this.streak = event.ok ? 0 : this.streak + 1;
    const score = clamp01(this.streak / 5);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Repeat failures", band, round2(score)), event.at);
  }

  reset(): void {
    this.streak = 0;
  }
}

/** A magnitude far from its rolling baseline. */
export class ValueSpikeDetector implements Detector {
  readonly id = "value-spike";
  readonly signalClass = "magnitude";
  private readonly window: number[] = [];
  private static readonly WINDOW_SIZE = 30;
  private static readonly MIN_SAMPLES = 5;

  observe(event: AnomalyEvent): AnomalyReading {
    let score = 0;
    if (this.window.length >= ValueSpikeDetector.MIN_SAMPLES) {
      const { mean, spread } = meanSpread(this.window);
      score = spread === 0 ? (event.magnitude === mean ? 0 : 1) : clamp01(Math.abs(event.magnitude - mean) / spread / 4);
    }
    this.window.push(event.magnitude);
    if (this.window.length > ValueSpikeDetector.WINDOW_SIZE) this.window.shift();
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Value spike", band, round2(score)), event.at);
  }

  reset(): void {
    this.window.length = 0;
  }
}

/** A call sequence that skips steps or moves backwards. */
export class SequenceJumpDetector implements Detector {
  readonly id = "sequence-jump";
  readonly signalClass = "order";
  private lastSequence: number | null = null;

  observe(event: AnomalyEvent): AnomalyReading {
    let score = 0;
    if (event.sequence !== undefined) {
      if (this.lastSequence !== null) {
        const gap = event.sequence - this.lastSequence;
        if (gap <= 0) score = 1;
        else if (gap > 1) score = clamp01(gap / 5);
      }
      this.lastSequence = event.sequence;
    }
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Sequence jump", band, round2(score)), event.at);
  }

  reset(): void {
    this.lastSequence = null;
  }
}

/** A location change, especially an impossible one. */
export class GeoDriftDetector implements Detector {
  readonly id = "geo-drift";
  readonly signalClass = "location";
  private lastLocation: string | null = null;
  private lastAt = 0;
  private static readonly IMPOSSIBLE_TRAVEL_MS = 15 * 60_000;

  observe(event: AnomalyEvent): AnomalyReading {
    let score = 0;
    if (event.location !== undefined && event.location.length > 0) {
      if (this.lastLocation !== null && this.lastLocation !== event.location) {
        score = event.at - this.lastAt < GeoDriftDetector.IMPOSSIBLE_TRAVEL_MS ? 1 : 0.6;
      }
      this.lastLocation = event.location;
      this.lastAt = event.at;
    }
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Geo drift", band, round2(score)), event.at);
  }

  reset(): void {
    this.lastLocation = null;
    this.lastAt = 0;
  }
}

/** Sessions the wall has not seen, or too many at once. */
export class SessionAnomalyDetector implements Detector {
  readonly id = "session-anomaly";
  readonly signalClass = "identity";
  private readonly seen = new Set<string>();
  private readonly recent: { session: string; at: number }[] = [];
  private static readonly WINDOW_MS = 5 * 60_000;
  private static readonly MAX_SESSIONS = 3;

  observe(event: AnomalyEvent): AnomalyReading {
    let score = 0;
    if (event.session !== undefined) {
      if (!this.seen.has(event.session)) score = 0.5;
      this.seen.add(event.session);
      this.recent.push({ session: event.session, at: event.at });
      while (this.recent.length > 0 && this.recent[0]!.at < event.at - SessionAnomalyDetector.WINDOW_MS) this.recent.shift();
      const distinct = new Set(this.recent.map((entry) => entry.session)).size;
      if (distinct > SessionAnomalyDetector.MAX_SESSIONS) score = 0.9;
    }
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Session anomaly", band, round2(score)), event.at);
  }

  reset(): void {
    this.seen.clear();
    this.recent.length = 0;
  }
}

/** Permission-shaped events piling up. */
export class EscalationAttemptsDetector implements Detector {
  readonly id = "escalation-attempts";
  readonly signalClass = "privilege";
  private readonly timestamps: number[] = [];
  private static readonly WINDOW_MS = 10 * 60_000;
  private static readonly PATTERN = /deny|denial|escalat|permission|privilege|permit|policy/iu;

  observe(event: AnomalyEvent): AnomalyReading {
    if (EscalationAttemptsDetector.PATTERN.test(event.kind) || EscalationAttemptsDetector.PATTERN.test(event.tool)) {
      this.timestamps.push(event.at);
    }
    while (this.timestamps.length > 0 && this.timestamps[0]! < event.at - EscalationAttemptsDetector.WINDOW_MS) this.timestamps.shift();
    const score = clamp01(this.timestamps.length / 3);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Escalation attempts", band, round2(score)), event.at);
  }

  reset(): void {
    this.timestamps.length = 0;
  }
}

/** Payload sizes far from their rolling baseline. */
export class PayloadAnomalyDetector implements Detector {
  readonly id = "payload-anomaly";
  readonly signalClass = "payload";
  private readonly window: number[] = [];
  private static readonly WINDOW_SIZE = 30;
  private static readonly MIN_SAMPLES = 5;
  private static readonly ABSOLUTE_CEILING = 5_000_000;

  observe(event: AnomalyEvent): AnomalyReading {
    let score = 0;
    const size = event.payloadBytes;
    if (size !== undefined) {
      if (size > PayloadAnomalyDetector.ABSOLUTE_CEILING) {
        score = 1;
      } else if (this.window.length >= PayloadAnomalyDetector.MIN_SAMPLES) {
        const { mean, spread } = meanSpread(this.window);
        score = spread === 0 ? (size === mean ? 0 : 1) : clamp01(Math.abs(size - mean) / spread / 4);
      }
      this.window.push(size);
      if (this.window.length > PayloadAnomalyDetector.WINDOW_SIZE) this.window.shift();
    }
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Payload anomaly", band, round2(score)), event.at);
  }

  reset(): void {
    this.window.length = 0;
  }
}

/** The same tool hammered inside a short window. */
export class RetryStormDetector implements Detector {
  readonly id = "retry-storm";
  readonly signalClass = "retry";
  private readonly recent: { tool: string; at: number }[] = [];
  private static readonly WINDOW_MS = 10_000;

  observe(event: AnomalyEvent): AnomalyReading {
    this.recent.push({ tool: event.tool, at: event.at });
    while (this.recent.length > 0 && this.recent[0]!.at < event.at - RetryStormDetector.WINDOW_MS) this.recent.shift();
    const count = this.recent.filter((entry) => entry.tool === event.tool).length;
    const score = clamp01((count - 1) / 5);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Retry storm", band, round2(score)), event.at);
  }

  reset(): void {
    this.recent.length = 0;
  }
}

/** Cumulative magnitude spend inside a window. */
export class BudgetBurnDetector implements Detector {
  readonly id = "budget-burn";
  readonly signalClass = "spend";
  private readonly window: { at: number; magnitude: number }[] = [];
  private readonly budget: number;
  private static readonly WINDOW_MS = 60_000;

  constructor(budget = 100) {
    this.budget = budget > 0 ? budget : 100;
  }

  observe(event: AnomalyEvent): AnomalyReading {
    this.window.push({ at: event.at, magnitude: Math.max(0, event.magnitude) });
    while (this.window.length > 0 && this.window[0]!.at < event.at - BudgetBurnDetector.WINDOW_MS) this.window.shift();
    const total = this.window.reduce((sum, entry) => sum + entry.magnitude, 0);
    const score = clamp01(total / this.budget);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Budget burn", band, round2(score)), event.at);
  }

  reset(): void {
    this.window.length = 0;
  }
}

/** Failed events piling up in a short window, consecutive or not. */
export class DenialSpikeDetector implements Detector {
  readonly id = "denial-spike";
  readonly signalClass = "denial";
  private readonly timestamps: number[] = [];
  private static readonly WINDOW_MS = 2 * 60_000;

  observe(event: AnomalyEvent): AnomalyReading {
    if (!event.ok) this.timestamps.push(event.at);
    while (this.timestamps.length > 0 && this.timestamps[0]! < event.at - DenialSpikeDetector.WINDOW_MS) this.timestamps.shift();
    const score = clamp01(this.timestamps.length / 5);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Denial spike", band, round2(score)), event.at);
  }

  reset(): void {
    this.timestamps.length = 0;
  }
}

/** A tool returning after a long silence. */
export class DormantReturnDetector implements Detector {
  readonly id = "dormant-return";
  readonly signalClass = "dormancy";
  private readonly lastAtByTool = new Map<string, number>();

  observe(event: AnomalyEvent): AnomalyReading {
    let score = 0;
    const last = this.lastAtByTool.get(event.tool);
    if (last !== undefined) {
      const gap = event.at - last;
      if (gap > 24 * 3_600_000) score = 1;
      else if (gap > 6 * 3_600_000) score = 0.8;
      else if (gap > 3_600_000) score = 0.4;
    }
    this.lastAtByTool.set(event.tool, event.at);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Dormant return", band, round2(score)), event.at);
  }

  reset(): void {
    this.lastAtByTool.clear();
  }
}

/** Timestamps moving backwards. */
export class TimeTravelDetector implements Detector {
  readonly id = "time-travel";
  readonly signalClass = "integrity";
  private lastAt: number | null = null;

  observe(event: AnomalyEvent): AnomalyReading {
    let score = 0;
    if (this.lastAt !== null && event.at < this.lastAt) score = 1;
    this.lastAt = this.lastAt === null ? event.at : Math.max(this.lastAt, event.at);
    const band = bandOf(round2(score));
    return reading(this.id, score, noteFor("Time travel", band, round2(score)), event.at);
  }

  reset(): void {
    this.lastAt = null;
  }
}

/* ------------------------------------------------------------------ *
 * Specs, wall, and diagnostics
 * ------------------------------------------------------------------ */

export const DETECTOR_SPECS: readonly DetectorSpec[] = [
  { id: "burst-volume", name: "Burst volume detector", signalClass: "volume", description: "Many events inside a short window.", windowSize: 60 },
  { id: "odd-hours", name: "Odd hours detector", signalClass: "time", description: "Activity outside the operator's working hours.", windowSize: 1 },
  { id: "first-use", name: "First use detector", signalClass: "novelty", description: "First sighting of a tool, kind, or pair.", windowSize: 0 },
  { id: "scope-creep", name: "Scope creep detector", signalClass: "breadth", description: "The working set of tools widening beyond its usual shape.", windowSize: 20 },
  { id: "repeat-failures", name: "Repeat failures detector", signalClass: "failure", description: "A run of failures in a row.", windowSize: 0 },
  { id: "value-spike", name: "Value spike detector", signalClass: "magnitude", description: "A magnitude far from its rolling baseline.", windowSize: 30 },
  { id: "sequence-jump", name: "Sequence jump detector", signalClass: "order", description: "A call sequence that skips steps or moves backwards.", windowSize: 0 },
  { id: "geo-drift", name: "Geo drift detector", signalClass: "location", description: "A location change, especially an impossible one.", windowSize: 0 },
  { id: "session-anomaly", name: "Session anomaly detector", signalClass: "identity", description: "Unseen sessions, or too many at once.", windowSize: 5 },
  { id: "escalation-attempts", name: "Escalation attempts detector", signalClass: "privilege", description: "Permission-shaped events piling up.", windowSize: 10 },
  { id: "payload-anomaly", name: "Payload anomaly detector", signalClass: "payload", description: "Payload sizes far from their rolling baseline.", windowSize: 30 },
  { id: "retry-storm", name: "Retry storm detector", signalClass: "retry", description: "The same tool hammered inside a short window.", windowSize: 10 },
  { id: "budget-burn", name: "Budget burn detector", signalClass: "spend", description: "Cumulative magnitude spend inside a window.", windowSize: 60 },
  { id: "denial-spike", name: "Denial spike detector", signalClass: "denial", description: "Failed events piling up in a short window.", windowSize: 2 },
  { id: "dormant-return", name: "Dormant return detector", signalClass: "dormancy", description: "A tool returning after a long silence.", windowSize: 0 },
  { id: "time-travel", name: "Time travel detector", signalClass: "integrity", description: "Timestamps moving backwards.", windowSize: 0 },
];

/** The live detector set; the runtime holds one wall. */
export class DetectorWall {
  private readonly detectors: readonly Detector[] = [
    new BurstVolumeDetector(),
    new OddHoursDetector(),
    new FirstUseDetector(),
    new ScopeCreepDetector(),
    new RepeatFailuresDetector(),
    new ValueSpikeDetector(),
    new SequenceJumpDetector(),
    new GeoDriftDetector(),
    new SessionAnomalyDetector(),
    new EscalationAttemptsDetector(),
    new PayloadAnomalyDetector(),
    new RetryStormDetector(),
    new BudgetBurnDetector(),
    new DenialSpikeDetector(),
    new DormantReturnDetector(),
    new TimeTravelDetector(),
  ];
  private readings = 0;
  private loud = 0;

  /** Observe one event across every detector. */
  observe(event: AnomalyEvent): readonly AnomalyReading[] {
    const results = this.detectors.map((detector) => detector.observe(event));
    this.readings += 1;
    if (results.some((result) => result.band === "loud")) this.loud += 1;
    return results;
  }

  /** The loudest reading for one event, or null when everything is quiet. */
  loudest(event: AnomalyEvent): AnomalyReading | null {
    const results = this.observe(event);
    let worst: AnomalyReading | null = null;
    for (const result of results) {
      if (result.band === "quiet") continue;
      if (worst === null || result.score > worst.score) worst = result;
    }
    return worst;
  }

  rollup(): { readings: number; loud: number; loudRate: number } {
    return {
      readings: this.readings,
      loud: this.loud,
      loudRate: this.readings === 0 ? 0 : Math.round((this.loud / this.readings) * 1000) / 1000,
    };
  }

  reset(): void {
    for (const detector of this.detectors) detector.reset();
    this.readings = 0;
    this.loud = 0;
  }
}

export interface AnomalyDiagnostics {
  readonly detector: string;
  readonly signalClass: string;
  readonly windowSize: number;
  readonly ready: boolean;
}

/** Deterministic diagnostics: ids unique, classes non-empty, windows sane. */
export function anomalyDiagnostics(): readonly AnomalyDiagnostics[] {
  const ids = new Set(DETECTOR_SPECS.map((spec) => spec.id));
  return DETECTOR_SPECS.map((spec) => ({
    detector: spec.id,
    signalClass: spec.signalClass,
    windowSize: spec.windowSize,
    ready: ids.size === DETECTOR_SPECS.length && spec.signalClass.length > 0 && spec.windowSize >= 0,
  }));
}
