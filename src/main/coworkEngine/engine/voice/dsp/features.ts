/**
 * Voice DSP: spectral and energy feature statistics.
 *
 * Closed-form summaries over frames of one mono buffer: percentiles, SNR,
 * spectral centroid, spread, flatness, and rolloff. These are the honest
 * descriptors used when transcription is unavailable — they describe the
 * audio without claiming to recognize speech.
 */
import type { SegmentAudioStats } from '../types';
import { RealFft } from './fft';
import { makeWindow } from './windows';

/** Percentile of sorted values with linear interpolation between ranks. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

/** Robust SNR estimate: 90th percentile energy minus 20th, in dB. */
export function estimateSnrDb(energiesDb: readonly number[]): number {
  if (energiesDb.length === 0) return 0;
  const sorted = [...energiesDb].sort((a, b) => a - b);
  return percentile(sorted, 90) - percentile(sorted, 20);
}

/** Fraction of frames marked voiced. */
export function voicedRatio(voiced: readonly boolean[]): number {
  if (voiced.length === 0) return 0;
  let count = 0;
  for (const v of voiced) if (v) count += 1;
  return count / voiced.length;
}

/** One-shot spectral analyzer for a single frame window. */
export class SpectralAnalyzer {
  private readonly fft: RealFft;
  private readonly window: Float64Array;
  readonly nFft: number;
  readonly sampleRate: number;

  /** Allocate the transform and window for a fixed FFT size. */
  constructor(nFft: number, sampleRate: number, windowName: 'hann' | 'blackman' = 'hann') {
    this.nFft = nFft;
    this.sampleRate = sampleRate;
    this.fft = new RealFft(nFft);
    this.window = makeWindow(windowName, nFft);
  }

  /** Frequency in Hz of a spectral bin. */
  private binHz(k: number): number {
    return (k * this.sampleRate) / this.nFft;
  }

  /** Power-weighted mean frequency in Hz. */
  spectralCentroid(samples: Float32Array): number {
    const spectrum = this.powerOf(samples);
    let weighted = 0;
    let total = 0;
    for (let k = 0; k < spectrum.length; k++) {
      weighted += spectrum[k] * this.binHz(k);
      total += spectrum[k];
    }
    return total > 1e-12 ? weighted / total : 0;
  }

  /** Power-weighted standard deviation around the centroid, in Hz. */
  spectralSpread(samples: Float32Array): number {
    const spectrum = this.powerOf(samples);
    const centroid = this.spectralCentroid(samples);
    let weighted = 0;
    let total = 0;
    for (let k = 0; k < spectrum.length; k++) {
      const d = this.binHz(k) - centroid;
      weighted += spectrum[k] * d * d;
      total += spectrum[k];
    }
    return total > 1e-12 ? Math.sqrt(weighted / total) : 0;
  }

  /** Geometric/arithmetic mean ratio of the power spectrum, in [0, 1]. */
  spectralFlatness(samples: Float32Array): number {
    const spectrum = this.powerOf(samples);
    let logSum = 0;
    let sum = 0;
    let count = 0;
    for (let k = 1; k < spectrum.length; k++) {
      const v = Math.max(spectrum[k], 1e-12);
      logSum += Math.log(v);
      sum += v;
      count += 1;
    }
    if (count === 0 || sum <= 0) return 1;
    return Math.max(0, Math.min(1, Math.exp(logSum / count) / (sum / count)));
  }

  /** Frequency below which `fraction` of total power lies. */
  spectralRolloff(samples: Float32Array, fraction = 0.95): number {
    const spectrum = this.powerOf(samples);
    let total = 0;
    for (let k = 0; k < spectrum.length; k++) total += spectrum[k];
    if (total <= 1e-12) return 0;
    let cumulative = 0;
    for (let k = 0; k < spectrum.length; k++) {
      cumulative += spectrum[k];
      if (cumulative >= total * fraction) return this.binHz(k);
    }
    return this.binHz(spectrum.length - 1);
  }

  /** Windowed, normalized power spectrum for one frame. */
  private powerOf(samples: Float32Array): Float64Array {
    const buf = new Float64Array(this.nFft);
    const n = Math.min(samples.length, this.nFft);
    for (let i = 0; i < n; i++) buf[i] = samples[i] * this.window[i];
    const power = this.fft.powerSpectrum(buf);
    let windowEnergy = 0;
    for (let i = 0; i < this.window.length; i++) windowEnergy += this.window[i];
    const scale = windowEnergy > 0 ? 1 / windowEnergy : 1;
    for (let k = 0; k < power.length; k++) power[k] *= scale;
    return power;
  }
}

/** Aggregate audio statistics for one mono buffer, computed hop-stepped. */
export function analyzeSegment(samples: Float32Array, sampleRate: number, hopMs: number): SegmentAudioStats {
  const nFft = 512;
  const analyzer = new SpectralAnalyzer(nFft, sampleRate);
  const hop = Math.max(1, Math.round((hopMs * sampleRate) / 1000));
  const rmsDbValues: number[] = [];
  const centroids: number[] = [];
  const flatness: number[] = [];
  const rolloffs: number[] = [];
  let peak = 0;
  let frames = 0;
  for (let start = 0; start + nFft <= samples.length; start += hop) {
    const frame = samples.subarray(start, start + nFft);
    let sumSquares = 0;
    for (let i = 0; i < frame.length; i++) {
      sumSquares += frame[i] * frame[i];
      const magnitude = Math.abs(frame[i]);
      if (magnitude > peak) peak = magnitude;
    }
    rmsDbValues.push(Math.max(-120, 20 * Math.log10(Math.max(Math.sqrt(sumSquares / frame.length), 1e-6))));
    centroids.push(analyzer.spectralCentroid(frame));
    flatness.push(analyzer.spectralFlatness(frame));
    rolloffs.push(analyzer.spectralRolloff(frame));
    frames += 1;
  }
  const sorted = [...rmsDbValues].sort((a, b) => a - b);
  const mean = (values: readonly number[]): number =>
    values.length === 0 ? -120 : values.reduce((acc, v) => acc + v, 0) / values.length;
  return {
    durationMs: sampleRate > 0 ? (samples.length / sampleRate) * 1000 : 0,
    frameCount: frames,
    rmsDbfsMean: mean(rmsDbValues),
    rmsDbfsLowP20: percentile(sorted, 20),
    rmsDbfsHighP90: percentile(sorted, 90),
    snrDb: estimateSnrDb(rmsDbValues),
    peakDbfs: Math.max(-120, 20 * Math.log10(Math.max(peak, 1e-6))),
    centroidMeanHz: mean(centroids),
    flatnessMean: mean(flatness),
    rolloff95MeanHz: mean(rolloffs)
  };
}
