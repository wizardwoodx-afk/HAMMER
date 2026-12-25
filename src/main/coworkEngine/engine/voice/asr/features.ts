/**
 * ASR feature frames.
 *
 * Extracts log-mel frames and their CMVN-normalized counterparts from a mono
 * Float32Array at an injected sample rate. The result is an explicit feature
 * descriptor with geometry and aggregate statistics — there is no recognizer,
 * provider, or audio I/O in this module.
 */
import { ValidationError } from '../../shared/errors';
import { analyzeSegment } from '../dsp/features';
import { MelFrontend, cmvnNormalize, deltaFeatures, concatFeatures } from '../dsp/mel';
import { msToSamples, samplesToMs, type AsrFeatureSet } from '../types';

/** Geometry and tuning for feature extraction. */
export interface FeatureExtractorOptions {
  readonly sampleRate: number;
  readonly frameMs: number;
  readonly hopMs: number;
  readonly nMels?: number;
  readonly nFft?: number;
  readonly window?: 'hann' | 'hamming' | 'blackman' | 'blackman-harris' | 'bartlett' | 'kaiser6';
  /** Append first-order deltas to the normalized frames. */
  readonly withDeltas?: boolean;
}

/** Extract log-mel feature frames from a mono buffer. */
export class AsrFeatureExtractor {
  readonly sampleRate: number;
  readonly frameMs: number;
  readonly hopMs: number;
  readonly nMels: number;
  readonly nFft: number;
  private readonly frontend: MelFrontend;
  private readonly withDeltas: boolean;

  /** Validate frame geometry against the injected rate. */
  constructor(options: FeatureExtractorOptions) {
    if (options.sampleRate <= 0) {
      throw new ValidationError('voice.asr.invalid_rate', 'sampleRate must be positive');
    }
    const frameSamples = msToSamples(options.frameMs, options.sampleRate);
    const hopSamples = msToSamples(options.hopMs, options.sampleRate);
    const nFft = options.nFft ?? 512;
    this.sampleRate = options.sampleRate;
    this.frameMs = options.frameMs;
    this.hopMs = options.hopMs;
    this.nMels = options.nMels ?? 40;
    this.nFft = nFft;
    this.withDeltas = options.withDeltas === true;
    this.frontend = new MelFrontend({
      nMels: this.nMels,
      nFft,
      frameSamples,
      hopSamples,
      sampleRate: options.sampleRate,
      ...(options.window !== undefined ? { window: options.window } : {})
    });
  }

  /** Extract the feature descriptor for one mono buffer. */
  extract(samples: Float32Array): AsrFeatureSet {
    const frames = this.frontend.bufferLogMel(samples);
    let normalized = cmvnNormalize(frames);
    if (this.withDeltas && frames.length > 0) {
      normalized = concatFeatures(normalized, deltaFeatures(normalized));
    }
    return {
      sampleRate: this.sampleRate,
      nMels: frames.length > 0 ? frames[0].length : this.nMels,
      frameMs: this.frameMs,
      hopMs: this.hopMs,
      frameCount: frames.length,
      frames,
      normalized,
      stats: analyzeSegment(samples, this.sampleRate, this.hopMs)
    };
  }

  /** Duration in millis of a sample count at this extractor's rate. */
  durationOf(sampleCount: number): number {
    return samplesToMs(sampleCount, this.sampleRate);
  }
}
