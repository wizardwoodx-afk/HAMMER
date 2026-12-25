/**
 * Voice DSP: PCM conversion, level metering, resampling, and bounded buffers.
 *
 * The DSP core works exclusively in mono float32 in [-1, 1]. This module owns
 * the numeric boundary: encoding conversion, downmix, streaming resamplers,
 * level meters, DC removal, normalization, and a fixed-capacity ring used for
 * pre-roll capture. No audio device or file access lives here.
 */
import { ValidationError } from '../../shared/errors';
import { PCM_SAMPLE_BYTES, type AudioSpec, type LevelStats, type PcmEncoding } from '../types';

/** Convert float samples to signed 16-bit integers with clamping. */
export function s16FromFloat(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] < -1 ? -1 : samples[i] > 1 ? 1 : samples[i];
    out[i] = Math.round(v * 32767);
  }
  return out;
}

/** Convert signed 16-bit samples to float32 in [-1, 1]. */
export function floatFromS16(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 32768;
  return out;
}

/** Clamp a float frame into [-1, 1] in place. */
export function clampFloat(samples: Float32Array): Float32Array {
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (v > 1) samples[i] = 1;
    else if (v < -1) samples[i] = -1;
  }
  return samples;
}

/** Decode interleaved PCM bytes into per-channel float32 planes. */
export function decodePcm(bytes: Uint8Array, spec: AudioSpec): readonly Float32Array[] {
  const bytesPerSample = PCM_SAMPLE_BYTES[spec.encoding];
  const bytesPerFrame = bytesPerSample * spec.channels;
  const frames = Math.floor(bytes.length / bytesPerFrame);
  const channels: Float32Array[] = [];
  for (let c = 0; c < spec.channels; c++) channels.push(new Float32Array(frames));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < spec.channels; c++) {
      channels[c][f] = readSample(view, f * bytesPerFrame + c * bytesPerSample, spec.encoding);
    }
  }
  return channels;
}

/** Read one little-endian sample of the given encoding. */
function readSample(view: DataView, offset: number, encoding: PcmEncoding): number {
  switch (encoding) {
    case 's16le':
      return view.getInt16(offset, true) / 32768;
    case 's32le':
      return view.getInt32(offset, true) / 2147483648;
    case 'f32le':
      return view.getFloat32(offset, true);
    case 'u8':
      return (view.getUint8(offset) - 128) / 128;
  }
}

/** Write one little-endian sample of the given encoding. */
function writeSample(view: DataView, offset: number, encoding: PcmEncoding, sample: number): void {
  const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
  switch (encoding) {
    case 's16le':
      view.setInt16(offset, Math.round(clamped * 32767), true);
      return;
    case 's32le':
      view.setInt32(offset, Math.round(clamped * 2147483647), true);
      return;
    case 'f32le':
      view.setFloat32(offset, sample, true);
      return;
    case 'u8':
      view.setUint8(offset, Math.round(clamped * 127) + 128);
      return;
  }
}

/** Encode mono float samples into bytes of the target encoding. */
export function encodeMonoPcm(samples: Float32Array, encoding: PcmEncoding): Uint8Array {
  const bytesPerSample = PCM_SAMPLE_BYTES[encoding];
  const out = new Uint8Array(samples.length * bytesPerSample);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) writeSample(view, i * bytesPerSample, encoding, samples[i]);
  return out;
}

/** Downmix interleaved float PCM to mono with equal-power weighting. */
export function downmixToMono(interleaved: Float32Array, channels: number): Float32Array {
  if (channels === 1) return interleaved;
  const frames = Math.floor(interleaved.length / channels);
  const out = new Float32Array(frames);
  const gain = 1 / Math.sqrt(channels);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += interleaved[f * channels + c];
    out[f] = sum * gain;
  }
  return out;
}

/** One-step boundary helper: bytes and spec to mono float32. */
export function decodeToMono(bytes: Uint8Array, spec: AudioSpec): Float32Array {
  const channels = decodePcm(bytes, spec);
  if (channels.length === 1) return channels[0];
  const frames = channels[0].length;
  const out = new Float32Array(frames);
  const gain = 1 / Math.sqrt(channels.length);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (const channel of channels) sum += channel[f];
    out[f] = sum * gain;
  }
  return out;
}

/** Streaming linear-interpolation resampler. */
export class LinearResampler {
  private readonly ratio: number;
  private prev = 0;
  private hasPrev = false;
  private pos = 0;

  /** Validate positive rates and compute the step ratio. */
  constructor(fromRate: number, toRate: number) {
    if (fromRate <= 0 || toRate <= 0) {
      throw new ValidationError('voice.pcm.invalid_rate', `Resampler rates must be positive, got ${fromRate}->${toRate}`);
    }
    this.ratio = fromRate / toRate;
  }

  /** Exact output length produced by a given input length. */
  static outputLength(inputLength: number, fromRate: number, toRate: number): number {
    return Math.max(0, Math.floor((inputLength * toRate) / fromRate));
  }

  /** Push a chunk and return the resampled mono chunk, continuous across calls. */
  process(input: Float32Array): Float32Array {
    if (input.length === 0) return new Float32Array(0);
    const prepend = this.hasPrev;
    const virtualLen = input.length + (prepend ? 1 : 0);
    const get = (i: number): number => (prepend ? (i === 0 ? this.prev : input[i - 1]) : input[i]);
    const outputs: number[] = [];
    let pos = this.pos;
    while (pos + 1 < virtualLen) {
      const int = Math.floor(pos);
      const frac = pos - int;
      outputs.push(get(int) * (1 - frac) + get(int + 1) * frac);
      pos += this.ratio;
    }
    this.pos = pos - (virtualLen - 1);
    this.prev = input[input.length - 1];
    this.hasPrev = true;
    return new Float32Array(outputs);
  }

  /** Emit the final sample at end of stream when the position allows. */
  flush(): Float32Array {
    const out = this.hasPrev && this.pos <= 0 ? new Float32Array([this.prev]) : new Float32Array(0);
    this.pos = 0;
    return out;
  }
}

/** Streaming Blackman-windowed sinc resampler. */
export class SincResampler {
  private readonly ratio: number;
  private readonly halfWidth: number;
  private readonly cutoff: number;
  private readonly history: Float32Array;
  private historyLength = 0;
  private pos = 0;

  /** Validate rates and tap width, then set the kernel cutoff. */
  constructor(fromRate: number, toRate: number, halfWidth = 12) {
    if (fromRate <= 0 || toRate <= 0) {
      throw new ValidationError('voice.pcm.invalid_rate', `Resampler rates must be positive, got ${fromRate}->${toRate}`);
    }
    if (halfWidth < 2 || halfWidth > 64) {
      throw new ValidationError('voice.pcm.invalid_taps', `Sinc halfWidth must be in [2, 64], got ${halfWidth}`);
    }
    this.ratio = fromRate / toRate;
    this.halfWidth = halfWidth;
    this.cutoff = Math.min(1, toRate / fromRate) * 0.92;
    this.history = new Float32Array(halfWidth * 4 + 8);
  }

  /** Windowed-sinc kernel value at time offset t. */
  private kernel(t: number): number {
    if (Math.abs(t) >= this.halfWidth) return 0;
    const scaled = t * this.cutoff;
    const sinc = Math.abs(scaled) < 1e-9 ? 1 : Math.sin(Math.PI * scaled) / (Math.PI * scaled);
    const x = (t / this.halfWidth + 1) / 2;
    const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x);
    return this.cutoff * sinc * window;
  }

  /** Append one sample, shifting history when the bounded buffer fills. */
  private pushSample(sample: number): void {
    if (this.historyLength === this.history.length) {
      this.history.copyWithin(0, this.halfWidth);
      this.historyLength -= this.halfWidth;
    }
    this.history[this.historyLength++] = sample;
  }

  /** Push a chunk and return resampled mono samples. */
  process(input: Float32Array): Float32Array {
    const outputs: number[] = [];
    for (let i = 0; i < input.length; i++) this.pushSample(input[i]);
    while (this.pos <= this.historyLength - this.halfWidth - 1) {
      outputs.push(this.evaluate(this.pos));
      this.pos += this.ratio;
    }
    if (this.historyLength >= this.halfWidth * 2) {
      const keep = this.halfWidth * 2 + 1;
      const drop = this.historyLength - keep;
      if (drop > 0) {
        this.history.copyWithin(0, drop);
        this.historyLength -= drop;
        this.pos -= drop;
      }
    }
    if (this.pos < 0) this.pos = 0;
    return new Float32Array(outputs);
  }

  /** Evaluate the interpolated output at an absolute history position. */
  private evaluate(pos: number): number {
    const center = Math.floor(pos);
    let sum = 0;
    let weightSum = 0;
    for (let k = center - this.halfWidth + 1; k <= center + this.halfWidth; k++) {
      if (k < 0 || k >= this.historyLength) continue;
      const h = this.kernel(pos - k);
      sum += this.history[k] * h;
      weightSum += h;
    }
    return weightSum !== 0 ? sum / weightSum : 0;
  }

  /** Flush remaining samples at end of stream. */
  flush(): Float32Array {
    const outputs: number[] = [];
    while (this.pos < this.historyLength) {
      outputs.push(this.evaluate(this.pos));
      this.pos += this.ratio;
      if (outputs.length > this.historyLength * this.ratio + 8) break;
    }
    this.historyLength = 0;
    this.pos = 0;
    return new Float32Array(outputs);
  }
}

/** Choose a resampler: sinc for awkward ratios, linear otherwise. */
export function makeResampler(fromRate: number, toRate: number): LinearResampler | SincResampler {
  if (fromRate === toRate) return new LinearResampler(fromRate, toRate);
  const ratio = fromRate / toRate;
  const nearInteger = Math.abs(ratio - Math.round(ratio)) < 1e-6;
  if (nearInteger && (ratio >= 1 || ratio <= 0.5)) return new LinearResampler(fromRate, toRate);
  return new SincResampler(fromRate, toRate);
}

/** Measure RMS, peak, crest factor, and zero-crossing rate for one frame. */
export function measureLevels(frame: Float32Array): LevelStats {
  const n = frame.length;
  if (n === 0) return { rmsDbfs: -120, peakDbfs: -120, crestFactorDb: 0, zcr: 0 };
  let sumSquares = 0;
  let peak = 0;
  let crossings = 0;
  let prevSign = frame[0] >= 0 ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const v = frame[i];
    sumSquares += v * v;
    const magnitude = v < 0 ? -v : v;
    if (magnitude > peak) peak = magnitude;
    const sign = v >= 0 ? 1 : -1;
    if (sign !== prevSign) {
      crossings += 1;
      prevSign = sign;
    }
  }
  const rmsDbfs = Math.max(-120, 20 * Math.log10(Math.max(Math.sqrt(sumSquares / n), 1e-6)));
  const peakDbfs = Math.max(-120, 20 * Math.log10(Math.max(peak, 1e-6)));
  return {
    rmsDbfs,
    peakDbfs,
    crestFactorDb: peakDbfs - rmsDbfs,
    zcr: crossings / n
  };
}

/** Streaming one-pole high-pass DC remover. */
export class DcRemover {
  private readonly a: number;
  private prevInput = 0;
  private prevOutput = 0;
  private primed = false;

  /** Validate the cutoff against the Nyquist frequency. */
  constructor(sampleRate: number, cutoffHz = 25) {
    if (sampleRate <= 0) throw new ValidationError('voice.pcm.invalid_rate', 'DcRemover sampleRate must be positive');
    if (cutoffHz <= 0 || cutoffHz >= sampleRate / 2) {
      throw new ValidationError('voice.pcm.invalid_cutoff', 'DcRemover cutoffHz must be in (0, Nyquist)');
    }
    this.a = 1 - (2 * Math.PI * cutoffHz) / sampleRate;
  }

  /** Remove DC in place, returning the same array for chaining. */
  processInPlace(samples: Float32Array): Float32Array {
    if (!this.primed && samples.length > 0) {
      this.prevInput = samples[0];
      this.primed = true;
    }
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const y = x - this.prevInput + this.a * this.prevOutput;
      this.prevInput = x;
      this.prevOutput = y;
      samples[i] = y;
    }
    return samples;
  }

  /** Reset streaming state for a new capture. */
  reset(): void {
    this.prevInput = 0;
    this.prevOutput = 0;
    this.primed = false;
  }
}

/** Peak-normalize a frame only when it clears the activation floor. */
export function normalizePeak(frame: Float32Array, targetDbfs: number, activationDbfs = -50): Float32Array {
  let peak = 0;
  for (let i = 0; i < frame.length; i++) {
    const magnitude = Math.abs(frame[i]);
    if (magnitude > peak) peak = magnitude;
  }
  const peakDbfs = 20 * Math.log10(Math.max(peak, 1e-6));
  if (peakDbfs < activationDbfs || peak === 0) return frame;
  const gain = Math.pow(10, (targetDbfs - peakDbfs) / 20);
  for (let i = 0; i < frame.length; i++) frame[i] = Math.max(-1, Math.min(1, frame[i] * gain));
  return frame;
}

/** Smoothly attenuate samples below a noise gate in place. */
export function softGate(frame: Float32Array, thresholdDbfs: number, rangeDb = 12): Float32Array {
  for (let i = 0; i < frame.length; i++) {
    const dbfs = 20 * Math.log10(Math.max(Math.abs(frame[i]), 1e-6));
    if (dbfs < thresholdDbfs) {
      const depth = Math.min(1, (thresholdDbfs - dbfs) / rangeDb);
      frame[i] *= Math.pow(10, (-depth * rangeDb) / 20);
    }
  }
  return frame;
}

/** Fixed-capacity float32 ring buffer for pre-roll capture. */
export class PcmRingBuffer {
  private readonly buffer: Float32Array;
  private readonly capacity: number;
  private writeIndex = 0;
  private filled = 0;

  /** Allocate a bounded buffer of at least one sample. */
  constructor(capacity: number) {
    if (capacity < 1) throw new ValidationError('voice.pcm.invalid_capacity', 'Ring capacity must be >= 1');
    this.capacity = capacity;
    this.buffer = new Float32Array(capacity);
  }

  /** Append samples, overwriting the oldest when over capacity. */
  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.buffer[this.writeIndex] = samples[i];
      this.writeIndex = (this.writeIndex + 1) % this.capacity;
    }
    this.filled = Math.min(this.capacity, this.filled + samples.length);
  }

  /** Number of samples currently held. */
  get available(): number {
    return this.filled;
  }

  /** Copy out the most recent `count` samples, oldest first. */
  readLast(count: number): Float32Array {
    const n = Math.min(count, this.filled);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const idx = (this.writeIndex - n + i + this.capacity * 2) % this.capacity;
      out[i] = this.buffer[idx];
    }
    return out;
  }

  /** Drain everything oldest-first and reset. */
  drain(): Float32Array {
    return this.readLast(this.filled).slice();
  }

  /** Drop all samples without copying. */
  clear(): void {
    this.writeIndex = 0;
    this.filled = 0;
  }
}

/** Concatenate float32 arrays into one new buffer. */
export function concatPcm(parts: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Duration in millis of a mono buffer at a sample rate. */
export function durationMs(samples: Float32Array | number, sampleRate: number): number {
  const n = typeof samples === 'number' ? samples : samples.length;
  return sampleRate > 0 ? (n / sampleRate) * 1000 : 0;
}

/** Frame a mono buffer into fixed-size frames, dropping a partial tail. */
export function framePcm(samples: Float32Array, frameSize: number, hopSize: number): readonly Float32Array[] {
  if (frameSize < 1 || hopSize < 1) {
    throw new ValidationError('voice.pcm.invalid_frame', 'framePcm sizes must be >= 1');
  }
  const frames: Float32Array[] = [];
  for (let start = 0; start + frameSize <= samples.length; start += hopSize) {
    frames.push(samples.slice(start, start + frameSize));
  }
  return frames;
}
