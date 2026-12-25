/**
 * Voice DSP: wake-word spotter.
 *
 * Two-stage template matching over log-mel frames:
 *   stage 1 - aligned CMVN cosine similarity over the template window,
 *   stage 2 - Sakoe-Chiba-banded DTW on frames that pass stage 1.
 * Enrollment extracts and normalizes frames from one Float32Array example;
 * hits carry both scores so callers can audit near-misses. A refractory
 * window suppresses repeats after an accepted hit.
 */
import type { WakeConfig } from '../config';
import type { WakeHit, WakeTemplate } from '../types';
import { MelFrontend, cmvnNormalize, cosineSimilarity, featureDistance } from './mel';

/** Result of a constrained DTW alignment. */
export interface DtwResult {
  readonly cost: number;
  readonly pathLength: number;
  readonly avgCost: number;
}

/** Constrained DTW between two frame sequences with a Sakoe-Chiba band. */
export function constrainedDtw(
  a: readonly Float32Array[],
  b: readonly Float32Array[],
  bandFraction: number
): DtwResult {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) {
    return { cost: Number.POSITIVE_INFINITY, pathLength: 0, avgCost: Number.POSITIVE_INFINITY };
  }
  const INF = Number.POSITIVE_INFINITY;
  const band = Math.max(1, Math.ceil(bandFraction * Math.max(n, m)));
  let prevRow = new Float64Array(m + 1).fill(INF);
  let currRow = new Float64Array(m + 1).fill(INF);
  prevRow[0] = 0;
  for (let i = 1; i <= n; i++) {
    currRow.fill(INF);
    const jLow = Math.max(1, Math.floor((i / n) * m - band));
    const jHigh = Math.min(m, Math.ceil((i / n) * m + band));
    for (let j = jLow; j <= jHigh; j++) {
      const local = featureDistance(a[i - 1], b[j - 1]);
      const best = Math.min(prevRow[j - 1], prevRow[j], currRow[j - 1]);
      currRow[j] = best === INF ? INF : best + local;
    }
    const swap = prevRow;
    prevRow = currRow;
    currRow = swap;
  }
  const cost = prevRow[m];
  if (!Number.isFinite(cost)) return { cost: INF, pathLength: 0, avgCost: INF };
  const pathLength = Math.max(n, m);
  return { cost, pathLength, avgCost: cost / pathLength };
}

/** Map an average DTW cost to a [0, 1] score. */
export function dtwScoreFromAvgCost(avgCost: number): number {
  if (!Number.isFinite(avgCost)) return 0;
  return 1 / (1 + avgCost);
}

/** Rolling buffer of live log-mel frames with trailing-window CMVN. */
class LiveFeatureRing {
  private readonly frames: Float32Array[] = [];
  private readonly capacity: number;
  private mean: Float64Array | null = null;
  private sigma: Float64Array | null = null;

  /** Capacity is floored so short phrases still have a usable window. */
  constructor(capacityFrames: number) {
    this.capacity = Math.max(16, capacityFrames);
  }

  /** Append a frame; normalization statistics refresh lazily. */
  push(frame: Float32Array): void {
    this.frames.push(frame);
    if (this.frames.length > this.capacity) this.frames.shift();
    this.mean = null;
    this.sigma = null;
  }

  /** Number of buffered frames. */
  get length(): number {
    return this.frames.length;
  }

  /** CMVN-normalize one frame against the trailing-window statistics. */
  normalize(frame: Float32Array): Float32Array {
    if (this.mean === null || this.sigma === null) this.recompute(frame.length);
    const out = new Float32Array(frame.length);
    for (let i = 0; i < frame.length; i++) {
      const mu = this.mean !== null ? this.mean[i] : 0;
      const sigma = this.sigma !== null && this.sigma[i] > 1e-6 ? this.sigma[i] : 1;
      out[i] = (frame[i] - mu) / sigma;
    }
    return out;
  }

  /** The last `count` CMVN-normalized frames, oldest first. */
  lastNormalized(count: number): readonly Float32Array[] {
    const start = Math.max(0, this.frames.length - count);
    const out: Float32Array[] = [];
    for (let i = start; i < this.frames.length; i++) out.push(this.normalize(this.frames[i]));
    return out;
  }

  /** Recompute trailing-window mean and standard deviation. */
  private recompute(dims: number): void {
    const mean = new Float64Array(dims);
    for (const frame of this.frames) for (let i = 0; i < dims; i++) mean[i] += frame[i];
    for (let i = 0; i < dims; i++) mean[i] /= Math.max(1, this.frames.length);
    const sigma = new Float64Array(dims);
    for (const frame of this.frames) {
      for (let i = 0; i < dims; i++) {
        const d = frame[i] - mean[i];
        sigma[i] += d * d;
      }
    }
    for (let i = 0; i < dims; i++) sigma[i] = Math.sqrt(sigma[i] / Math.max(1, this.frames.length));
    this.mean = mean;
    this.sigma = sigma;
  }

  /** Clear the ring and normalization cache. */
  clear(): void {
    this.frames.length = 0;
    this.mean = null;
    this.sigma = null;
  }
}

/** Mutable internal twin of a public template, for hit bookkeeping. */
type WakeTemplateInternal = { -readonly [K in keyof WakeTemplate]: WakeTemplate[K] };

/** Injected clock for enrollment and refractory timing. */
export interface WakeSpotterDeps {
  readonly now: () => number;
}

/** Result of one enrollment attempt, returned rather than thrown. */
export type EnrollOutcome =
  | { readonly ok: true; readonly template: WakeTemplate }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Two-stage wake spotter over a shared mel front-end. */
export class WakeSpotter {
  private readonly config: WakeConfig;
  private readonly frontend: MelFrontend;
  private readonly deps: WakeSpotterDeps;
  private readonly templates: WakeTemplateInternal[] = [];
  private readonly ring: LiveFeatureRing;
  private readonly refractoryUntil = new Map<string, number>();
  private stage1Evaluations = 0;
  private stage2Evaluations = 0;
  private acceptedHits = 0;
  private rejectedHits = 0;

  /** Size the live ring from the front-end's hop and sample rate. */
  constructor(config: WakeConfig, frontend: MelFrontend, deps: WakeSpotterDeps) {
    this.config = config;
    this.frontend = frontend;
    this.deps = deps;
    const framesPerSecond = frontend.sampleRate / frontend.hopSamples;
    this.ring = new LiveFeatureRing(Math.round(2.5 * framesPerSecond));
  }

  /** Enroll one spoken example of a wake phrase. */
  enroll(request: {
    readonly id: string;
    readonly name: string;
    readonly audio: Float32Array;
    readonly sampleRate: number;
    readonly artifactId: string | null;
  }): EnrollOutcome {
    if (request.sampleRate !== this.frontend.sampleRate) {
      return {
        ok: false,
        code: 'voice.wake.rate_mismatch',
        message: `enrollment audio is ${request.sampleRate} Hz but the front-end runs at ${this.frontend.sampleRate} Hz`
      };
    }
    const durationMs = (request.audio.length / request.sampleRate) * 1000;
    if (durationMs < this.config.minEnrollmentMs) {
      return { ok: false, code: 'voice.wake.too_short', message: `enrollment is ${Math.round(durationMs)} ms` };
    }
    if (durationMs > this.config.maxEnrollmentMs) {
      return { ok: false, code: 'voice.wake.too_long', message: `enrollment is ${Math.round(durationMs)} ms` };
    }
    const rawFrames = this.frontend.bufferLogMel(request.audio);
    if (rawFrames.length < 4) {
      return { ok: false, code: 'voice.wake.too_short', message: 'enrollment shorter than four feature frames' };
    }
    const frames = cmvnNormalize(rawFrames);
    const template: WakeTemplate = {
      id: request.id,
      name: request.name,
      frames,
      nMels: this.frontend.nMels,
      hopMs: (this.frontend.hopSamples / this.frontend.sampleRate) * 1000,
      sampleRate: request.sampleRate,
      artifactId: request.artifactId,
      createdAt: this.deps.now(),
      hitCount: 0,
      lastHitAt: null
    };
    this.templates.push({ ...template });
    this.enforcePerPhraseCap(request.name);
    return { ok: true, template };
  }

  /** Keep at most the configured number of examples per phrase name. */
  private enforcePerPhraseCap(name: string): void {
    const forPhrase = this.templates.filter((t) => t.name === name);
    if (forPhrase.length <= this.config.maxTemplatesPerPhrase) return;
    const excess = forPhrase.length - this.config.maxTemplatesPerPhrase;
    const evictIds = new Set(forPhrase.slice(0, excess).map((t) => t.id));
    for (let i = this.templates.length - 1; i >= 0; i--) {
      if (evictIds.has(this.templates[i].id)) this.templates.splice(i, 1);
    }
  }

  /** Remove one template by id. */
  removeTemplate(id: string): boolean {
    const index = this.templates.findIndex((t) => t.id === id);
    if (index < 0) return false;
    this.templates.splice(index, 1);
    this.refractoryUntil.delete(id);
    return true;
  }

  /** Remove every template for a phrase name. */
  removePhrase(name: string): number {
    let removed = 0;
    for (let i = this.templates.length - 1; i >= 0; i--) {
      if (this.templates[i].name === name) {
        this.templates.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  }

  /** Read-only view of enrolled templates. */
  listTemplates(): readonly WakeTemplate[] {
    return this.templates;
  }

  /** Number of enrolled templates. */
  get templateCount(): number {
    return this.templates.length;
  }

  /** Clear live ring and refractory state for a new session. */
  reset(): void {
    this.ring.clear();
    this.refractoryUntil.clear();
  }

  /** Feed one raw live frame; return a hit decision or null. */
  process(frame: Float32Array): WakeHit | null {
    this.ring.push(this.frontend.frameLogMel(frame, 0));
    if (this.templates.length === 0) return null;
    const now = this.deps.now();

    for (const template of this.templates) {
      const until = this.refractoryUntil.get(template.id) ?? 0;
      if (now < until) continue;
      if (this.ring.length < template.frames.length) continue;

      this.stage1Evaluations += 1;
      const window = this.ring.lastNormalized(template.frames.length);
      let similaritySum = 0;
      for (let i = 0; i < window.length; i++) similaritySum += cosineSimilarity(window[i], template.frames[i]);
      const stage1Score = similaritySum / window.length;
      if (stage1Score < this.config.stage1Threshold) continue;

      this.stage2Evaluations += 1;
      const dtw = constrainedDtw(window, template.frames, this.config.dtwBandFraction);
      const score = dtwScoreFromAvgCost(dtw.avgCost);
      const accepted = score >= this.config.stage2Threshold;
      const hit: WakeHit = {
        templateId: template.id,
        name: template.name,
        atMs: now,
        stage1Score,
        score,
        accepted
      };
      if (accepted) {
        this.acceptedHits += 1;
        template.hitCount += 1;
        template.lastHitAt = now;
        this.refractoryUntil.set(template.id, now + this.config.refractoryMs);
        return hit;
      }
      this.rejectedHits += 1;
      return hit;
    }
    return null;
  }

  /** Evaluation counters for diagnostics. */
  stats(): {
    readonly templates: number;
    readonly stage1Evaluations: number;
    readonly stage2Evaluations: number;
    readonly acceptedHits: number;
    readonly rejectedHits: number;
  } {
    return {
      templates: this.templates.length,
      stage1Evaluations: this.stage1Evaluations,
      stage2Evaluations: this.stage2Evaluations,
      acceptedHits: this.acceptedHits,
      rejectedHits: this.rejectedHits
    };
  }
}
