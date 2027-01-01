/**
 * Voice DSP: mel filterbank, DCT, and log-mel features.
 *
 * The log-mel spectrogram is the front-end representation used by wake
 * matching and offline feature analysis:
 *   frame -> power spectrum -> mel projection -> log -> optional DCT.
 * Filterbank and DCT weights are precomputed once; per-frame work is a
 * sparse weighted sum.
 */
import { ValidationError } from '../../shared/errors';
import { RealFft } from './fft';
import { makeWindow, powerSpectrumNormalization, type WindowName } from './windows';

/** Frequency in Hz to mel, HTK convention. */
export function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

/** Mel to frequency in Hz, inverse of `hzToMel`. */
export function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

/** Precomputed triangular mel filterbank over power-spectrum bins. */
export class MelFilterbank {
  readonly nMels: number;
  readonly nFft: number;
  readonly sampleRate: number;
  readonly fminHz: number;
  readonly fmaxHz: number;
  private readonly starts: Int32Array;
  private readonly weights: readonly Float64Array[];

  /** Validate geometry and precompute sparse triangle weights. */
  constructor(options: {
    readonly nMels: number;
    readonly nFft: number;
    readonly sampleRate: number;
    readonly fminHz?: number;
    readonly fmaxHz?: number;
  }) {
    const { nMels, nFft, sampleRate } = options;
    if (nMels < 8 || nMels > 128) {
      throw new ValidationError('voice.mel.invalid_bands', `nMels must be in [8, 128], got ${nMels}`);
    }
    if (nFft < 64 || (nFft & (nFft - 1)) !== 0) {
      throw new ValidationError('voice.mel.invalid_fft', `nFft must be a power of two >= 64, got ${nFft}`);
    }
    const binCount = nFft / 2 + 1;
    const nyquist = sampleRate / 2;
    const fmin = options.fminHz ?? 60;
    const fmax = Math.min(options.fmaxHz ?? nyquist - 100, nyquist);
    if (fmax <= fmin) {
      throw new ValidationError('voice.mel.invalid_range', `fmax (${fmax}) must exceed fmin (${fmin})`);
    }

    this.nMels = nMels;
    this.nFft = nFft;
    this.sampleRate = sampleRate;
    this.fminHz = fmin;
    this.fmaxHz = fmax;

    const melMin = hzToMel(fmin);
    const melMax = hzToMel(fmax);
    const bins = new Float64Array(nMels + 2);
    for (let i = 0; i < nMels + 2; i++) {
      const hz = melToHz(melMin + ((melMax - melMin) * i) / (nMels + 1));
      bins[i] = (hz * nFft) / sampleRate;
    }

    const starts = new Int32Array(nMels);
    const weights: Float64Array[] = [];
    for (let m = 0; m < nMels; m++) {
      const left = bins[m];
      const center = bins[m + 1];
      const right = bins[m + 2];
      const startBin = Math.max(0, Math.floor(left));
      const endBin = Math.min(binCount - 1, Math.ceil(right));
      const width = Math.max(1, endBin - startBin + 1);
      const w = new Float64Array(width);
      for (let bin = startBin; bin <= endBin; bin++) {
        let value = 0;
        if (bin >= left && bin <= right) {
          value = bin <= center
            ? (center > left ? (bin - left) / (center - left) : 0)
            : (right > center ? (right - bin) / (right - center) : 0);
        }
        w[bin - startBin] = value;
      }
      starts[m] = startBin;
      weights.push(w);
    }
    this.starts = starts;
    this.weights = weights;
  }

  /** Project a power spectrum onto the mel scale, writing into `out` if given. */
  apply(powerSpectrum: Float64Array, out?: Float64Array): Float64Array {
    const target = out ?? new Float64Array(this.nMels);
    if (target.length !== this.nMels) {
      throw new ValidationError('voice.mel.bad_output', `Mel output length must be ${this.nMels}`);
    }
    for (let m = 0; m < this.nMels; m++) {
      const start = this.starts[m];
      const weights = this.weights[m];
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += powerSpectrum[start + i] * weights[i];
      target[m] = sum;
    }
    return target;
  }
}

/** Precomputed orthonormal DCT-II matrix for cepstral coefficients. */
export class DctMatrix {
  readonly nOut: number;
  readonly nIn: number;
  private readonly table: Float64Array;

  /** Precompute the nOut x nIn transform matrix. */
  constructor(nOut: number, nIn: number) {
    if (nOut < 1 || nOut > nIn) {
      throw new ValidationError('voice.mel.invalid_dct', `DCT nOut must be in [1, nIn], got ${nOut}/${nIn}`);
    }
    this.nOut = nOut;
    this.nIn = nIn;
    this.table = new Float64Array(nOut * nIn);
    for (let k = 0; k < nOut; k++) {
      for (let n = 0; n < nIn; n++) {
        const scale = k === 0 ? Math.sqrt(1 / nIn) : Math.sqrt(2 / nIn);
        this.table[k * nIn + n] = scale * Math.cos((Math.PI * (2 * n + 1) * k) / (2 * nIn));
      }
    }
  }

  /** Apply the matrix: reads nIn inputs, writes nOut outputs. */
  apply(input: Float64Array | Float32Array, out?: Float64Array): Float64Array {
    const target = out ?? new Float64Array(this.nOut);
    if (target.length !== this.nOut) {
      throw new ValidationError('voice.mel.bad_output', `DCT output length must be ${this.nOut}`);
    }
    for (let k = 0; k < this.nOut; k++) {
      let sum = 0;
      const rowOffset = k * this.nIn;
      for (let n = 0; n < this.nIn; n++) sum += this.table[rowOffset + n] * input[n];
      target[k] = sum;
    }
    return target;
  }
}

/** Streaming log-mel front-end over raw sample frames. */
export class MelFrontend {
  readonly nMels: number;
  readonly nFft: number;
  readonly frameSamples: number;
  readonly hopSamples: number;
  readonly sampleRate: number;
  private readonly fft: RealFft;
  private readonly filterbank: MelFilterbank;
  private readonly window: Float64Array;
  private readonly norm: number;
  private readonly melScratch: Float64Array;
  private readonly floorDb: number;

  /** Validate geometry and assemble the window, FFT, and filterbank. */
  constructor(options: {
    readonly nMels: number;
    readonly nFft: number;
    readonly frameSamples: number;
    readonly hopSamples: number;
    readonly sampleRate: number;
    readonly window?: WindowName;
    readonly fminHz?: number;
    readonly fmaxHz?: number;
    readonly floorDb?: number;
  }) {
    this.nMels = options.nMels;
    this.nFft = options.nFft;
    this.frameSamples = options.frameSamples;
    this.hopSamples = options.hopSamples;
    this.sampleRate = options.sampleRate;
    if (options.frameSamples > options.nFft) {
      throw new ValidationError('voice.mel.bad_frame', 'frameSamples must be <= nFft');
    }
    if (options.hopSamples > options.frameSamples) {
      throw new ValidationError('voice.mel.bad_hop', 'hopSamples must be <= frameSamples');
    }
    this.fft = new RealFft(options.nFft);
    this.filterbank = new MelFilterbank({
      nMels: options.nMels,
      nFft: options.nFft,
      sampleRate: options.sampleRate,
      ...(options.fminHz !== undefined ? { fminHz: options.fminHz } : {}),
      ...(options.fmaxHz !== undefined ? { fmaxHz: options.fmaxHz } : {})
    });
    this.window = makeWindow(options.window ?? 'blackman', options.frameSamples);
    this.norm = powerSpectrumNormalization(this.window);
    this.melScratch = new Float64Array(options.nMels);
    this.floorDb = options.floorDb ?? -90;
  }

  /** Compute one log-mel frame from a raw sample window. Returns a fresh array. */
  frameLogMel(samples: Float32Array, startOffset = 0): Float32Array {
    const { frameSamples, nFft } = this;
    const windowed = new Float64Array(nFft);
    const count = Math.min(frameSamples, samples.length - startOffset);
    for (let i = 0; i < count; i++) windowed[i] = samples[startOffset + i] * this.window[i];
    const power = this.fft.powerSpectrum(windowed);
    for (let i = 0; i < power.length; i++) power[i] *= this.norm;
    const mel = this.filterbank.apply(power, this.melScratch);
    const out = new Float32Array(this.nMels);
    for (let m = 0; m < this.nMels; m++) {
      out[m] = Math.max(this.floorDb, 10 * Math.log10(Math.max(mel[m], 1e-10)));
    }
    return out;
  }

  /** Compute log-mel frames over a whole buffer at the configured hop. */
  bufferLogMel(samples: Float32Array): readonly Float32Array[] {
    const frames: Float32Array[] = [];
    for (let start = 0; start + this.frameSamples <= samples.length; start += this.hopSamples) {
      frames.push(this.frameLogMel(samples, start));
    }
    return frames;
  }
}

/** Cepstral mean and variance normalization over a frame sequence. */
export function cmvnNormalize(frames: readonly Float32Array[]): readonly Float32Array[] {
  if (frames.length === 0) return frames;
  const dims = frames[0].length;
  const mean = new Float64Array(dims);
  for (const frame of frames) for (let i = 0; i < dims; i++) mean[i] += frame[i];
  for (let i = 0; i < dims; i++) mean[i] /= frames.length;
  const variance = new Float64Array(dims);
  for (const frame of frames) {
    for (let i = 0; i < dims; i++) {
      const d = frame[i] - mean[i];
      variance[i] += d * d;
    }
  }
  for (let i = 0; i < dims; i++) variance[i] = Math.sqrt(variance[i] / frames.length);
  return frames.map((frame) => {
    const out = new Float32Array(dims);
    for (let i = 0; i < dims; i++) {
      const sigma = variance[i] > 1e-6 ? variance[i] : 1;
      out[i] = (frame[i] - mean[i]) / sigma;
    }
    return out;
  });
}

/** First-order delta features (central difference with edge clamping). */
export function deltaFeatures(frames: readonly Float32Array[]): readonly Float32Array[] {
  if (frames.length === 0) return frames;
  const dims = frames[0].length;
  const out: Float32Array[] = [];
  for (let t = 0; t < frames.length; t++) {
    const prev = frames[Math.max(0, t - 1)];
    const next = frames[Math.min(frames.length - 1, t + 1)];
    const d = new Float32Array(dims);
    for (let i = 0; i < dims; i++) d[i] = (next[i] - prev[i]) / 2;
    out.push(d);
  }
  return out;
}

/** Concatenate two aligned frame sequences into [a|b] vectors. */
export function concatFeatures(
  a: readonly Float32Array[],
  b: readonly Float32Array[]
): readonly Float32Array[] {
  const n = Math.min(a.length, b.length);
  const dims = a.length > 0 && b.length > 0 ? a[0].length + b[0].length : 0;
  const out: Float32Array[] = [];
  for (let t = 0; t < n; t++) {
    const row = new Float32Array(dims);
    row.set(a[t], 0);
    row.set(b[t], a[t].length);
    out.push(row);
  }
  return out;
}

/** Euclidean distance between two feature vectors. */
export function featureDistance(a: Float32Array | Float64Array, b: Float32Array | Float64Array): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/** Cosine similarity in [-1, 1], clamped for numeric noise. */
export function cosineSimilarity(a: Float32Array | Float64Array, b: Float32Array | Float64Array): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return Math.max(-1, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}
