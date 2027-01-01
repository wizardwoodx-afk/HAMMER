/**
 * L1 telemetry — aggregate observability over the L1Engine event stream.
 * Maintains counters, token/cost accounting and latency histograms per
 * subsystem (reflection, skills, memory, edge) without depending on any
 * external metrics SDK. Consumed by the CLI status output and the L4 audit.
 */
import type { L1EventBus, L1Topic } from './ports.js';
import { nowIso, l1Id, clamp } from './utils.js';

/** Latency histogram with bounded buckets (ms). */
export class LatencyHistogram {
  private readonly buckets = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
  private readonly counts = new Array<number>(this.buckets.length + 1).fill(0);
  private sum = 0;
  private count = 0;
  private max = 0;

  observe(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.sum += ms;
    this.count++;
    this.max = Math.max(this.max, ms);
    let idx = this.buckets.findIndex((b) => ms <= b);
    if (idx === -1) idx = this.buckets.length;
    this.counts[idx]++;
  }

  get observationCount(): number {
    return this.count;
  }

  get mean(): number {
    return this.count === 0 ? 0 : this.sum / this.count;
  }

  get pMax(): number {
    return this.max;
  }

  /** Cumulative distribution snapshot, e.g. { '≤100ms': 42, 'overflow': 3 }. */
  snapshot(): Record<string, number> {
    const out: Record<string, number> = {};
    let cumulative = 0;
    for (let i = 0; i < this.buckets.length; i++) {
      cumulative += this.counts[i];
      out[`<=${this.buckets[i]}ms`] = cumulative;
    }
    cumulative += this.counts[this.buckets.length];
    out.overflow = this.counts[this.buckets.length];
    out.total = cumulative;
    return out;
  }
}

/** Per-subsystem aggregates. */
export interface SubsystemStats {
  events: number;
  errors: number;
  latency: LatencyHistogram;
  /** Free-form numeric gauges (e.g. skillsCreated, memoriesWritten). */
  gauges: Map<string, number>;
}

function emptyStats(): SubsystemStats {
  return { events: 0, errors: 0, latency: new LatencyHistogram(), gauges: new Map() };
}

export interface TelemetrySnapshot {
  generatedAt: string;
  totalEvents: number;
  totalErrors: number;
  errorRate: number;
  subsystems: Record<string, { events: number; errors: number; meanLatencyMs: number; gauges: Record<string, number> }>;
  episode: { recorded: number; byOutcome: Record<string, number> };
  tokens: { estimatedIn: number; estimatedOut: number };
}

/**
 * L1Telemetry — subscribes to the L1 event bus and keeps rolling aggregates.
 * Pass `bus` to attach immediately, or feed events manually via `observe`.
 */
export class L1Telemetry {
  private readonly stats = new Map<string, SubsystemStats>();
  private readonly episodeOutcomes = new Map<string, number>();
  private totalEvents = 0;
  private totalErrors = 0;
  private tokensIn = 0;
  private tokensOut = 0;
  private readonly startedAt = nowIso();
  private unsubscribe?: () => void;

  constructor(private readonly bus?: L1EventBus) {
    if (this.bus) this.attach(this.bus);
  }

  /** Subscribe to all L1 events on the given bus. Returns a detach function. */
  attach(bus: L1EventBus): () => void {
    const original = bus.emit.bind(bus);
    const wrapped: L1EventBus['emit'] = (type, payload) => {
      this.observe(type, payload);
      original(type, payload);
    };
    bus.emit = wrapped;
    this.unsubscribe = () => {
      bus.emit = original;
    };
    return this.unsubscribe;
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Feed one event (also used by the wrapped bus path). */
  observe(type: string, payload: unknown): void {
    this.totalEvents++;
    const subsystem = subsystemOf(type);
    const stats = this.stats.get(subsystem) ?? emptyStats();
    stats.events++;
    const p = (payload ?? {}) as Record<string, unknown>;

    if (type === 'l1.error') {
      this.totalErrors++;
      stats.errors++;
    }
    if (type === 'l1.episode.recorded') {
      const outcome = typeof p.outcome === 'string' ? p.outcome : 'unknown';
      this.episodeOutcomes.set(outcome, (this.episodeOutcomes.get(outcome) ?? 0) + 1);
    }
    if (type === 'l1.reflection.completed') {
      const lessons = typeof p.lessons === 'number' ? p.lessons : 0;
      stats.gauges.set('lessons', (stats.gauges.get('lessons') ?? 0) + lessons);
    }
    if (type === 'l1.skills.created') {
      const count = typeof p.count === 'number' ? p.count : 0;
      stats.gauges.set('skillsCreated', (stats.gauges.get('skillsCreated') ?? 0) + count);
    }
    if (type === 'l1.skills.updated') {
      const count = typeof p.count === 'number' ? p.count : 0;
      stats.gauges.set('skillsUpdated', (stats.gauges.get('skillsUpdated') ?? 0) + count);
    }
    if (type === 'l1.edge.actions') {
      const count = typeof p.count === 'number' ? p.count : 0;
      stats.gauges.set('edgeActions', (stats.gauges.get('edgeActions') ?? 0) + count);
    }
    if (type === 'l1.memory.written') {
      const count = typeof p.count === 'number' ? p.count : 0;
      stats.gauges.set('memoriesWritten', (stats.gauges.get('memoriesWritten') ?? 0) + count);
    }
    this.stats.set(subsystem, stats);
  }

  /** Record a processing latency observation (from EpisodeProcessedResult). */
  observeLatency(subsystem: string, ms: number, tokens?: { in?: number; out?: number }): void {
    const stats = this.stats.get(subsystem) ?? emptyStats();
    stats.latency.observe(ms);
    this.tokensIn += tokens?.in ?? 0;
    this.tokensOut += tokens?.out ?? 0;
    this.stats.set(subsystem, stats);
  }

  /** Point-in-time snapshot for dashboards and the audit log. */
  snapshot(): TelemetrySnapshot {
    const subsystems: TelemetrySnapshot['subsystems'] = {};
    for (const [name, s] of this.stats) {
      subsystems[name] = {
        events: s.events,
        errors: s.errors,
        meanLatencyMs: Math.round(s.latency.mean * 100) / 100,
        gauges: Object.fromEntries(s.gauges),
      };
    }
    return {
      generatedAt: nowIso(),
      totalEvents: this.totalEvents,
      totalErrors: this.totalErrors,
      errorRate: this.totalEvents === 0 ? 0 : clamp(this.totalErrors / this.totalEvents, 0, 1),
      subsystems,
      episode: {
        recorded: [...this.episodeOutcomes.values()].reduce((a, b) => a + b, 0),
        byOutcome: Object.fromEntries(this.episodeOutcomes),
      },
      tokens: { estimatedIn: this.tokensIn, estimatedOut: this.tokensOut },
    };
  }

  /** Compact single-line summary for logs. */
  summary(): string {
    const s = this.snapshot();
    const parts = [
      `events=${s.totalEvents}`,
      `errors=${s.totalErrors}`,
      `episodes=${s.episode.recorded}`,
    ];
    for (const [name, sub] of Object.entries(s.subsystems)) {
      const gaugeStr = Object.entries(sub.gauges).map(([k, v]) => `${k}=${v}`).join(',');
      if (gaugeStr) parts.push(`${name}[${gaugeStr}]`);
    }
    return parts.join(' ');
  }

  /** Unique run id for correlating telemetry windows across restarts. */
  readonly windowId = l1Id('tel');
  readonly windowStartedAt = this.startedAt;
}

/** Map an event topic onto its subsystem bucket. */
export function subsystemOf(topic: string): string {
  if (topic.startsWith('l1.error')) return 'errors';
  if (topic.startsWith('l1.episode')) return 'episodes';
  if (topic.startsWith('l1.reflection')) return 'reflection';
  if (topic.startsWith('l1.skills')) return 'skills';
  if (topic.startsWith('l1.edge')) return 'skills';
  if (topic.startsWith('l1.memory')) return 'memory';
  if (topic.startsWith('l1.replay')) return 'memory';
  return 'other';
}

/** Typed list of topics the telemetry understands (for wiring checks). */
export const TELEMETRY_TOPICS: readonly L1Topic[] = [
  'l1.episode.recorded',
  'l1.reflection.completed',
  'l1.skills.created',
  'l1.skills.updated',
  'l1.edge.actions',
  'l1.memory.written',
  'l1.error',
];
