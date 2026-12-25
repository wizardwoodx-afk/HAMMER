/**
 * Voice DSP: radix-2 FFT.
 *
 * A fixed-size, precomputed-twiddle transform is all the speech front-end
 * needs: frames are always analyzed at one frozen size, so a general FFT
 * would only add indirection. The hot path is allocation-free.
 */
import { ValidationError } from '../../shared/errors';

/** Fixed-size complex radix-2 FFT. Size must be a power of two. */
export class ComplexFft {
  readonly size: number;
  private readonly levels: number;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly revTable: Uint32Array;

  /** Validate the size and precompute bit-reversal and twiddle tables. */
  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new ValidationError('voice.fft.invalid_size', `FFT size must be a power of two >= 2, got ${size}`);
    }
    this.size = size;
    this.levels = Math.round(Math.log2(size));
    this.cosTable = new Float64Array(size / 2);
    this.sinTable = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cosTable[i] = Math.cos((2 * Math.PI * i) / size);
      this.sinTable[i] = Math.sin((2 * Math.PI * i) / size);
    }
    this.revTable = new Uint32Array(size);
    for (let i = 0; i < size; i++) this.revTable[i] = reverseBits(i, this.levels);
  }

  /** In-place forward transform over the first `size` entries of re/im. */
  forward(re: Float64Array, im: Float64Array): void {
    const { size, revTable, cosTable, sinTable } = this;
    for (let i = 0; i < size; i++) {
      const j = revTable[i];
      if (j > i) {
        let tmp = re[i];
        re[i] = re[j];
        re[j] = tmp;
        tmp = im[i];
        im[i] = im[j];
        im[j] = tmp;
      }
    }
    for (let level = 2, half = 1; level <= size; level <<= 1, half <<= 1) {
      const stride = size / level;
      for (let start = 0; start < size; start += level) {
        for (let k = 0; k < half; k++) {
          const tw = k * stride;
          const wr = cosTable[tw];
          const wi = sinTable[tw];
          const i = start + k;
          const j = i + half;
          const tr = wr * re[j] - wi * im[j];
          const ti = wr * im[j] + wi * re[j];
          re[j] = re[i] - tr;
          im[j] = im[i] - ti;
          re[i] += tr;
          im[i] += ti;
        }
      }
    }
  }
}

/** Reverse the low `bits` bits of `value`. */
function reverseBits(value: number, bits: number): number {
  let out = 0;
  for (let i = 0; i < bits; i++) {
    out = (out << 1) | (value & 1);
    value >>>= 1;
  }
  return out >>> 0;
}

/** Real-input FFT producing magnitudes for bins [0, size/2]. */
export class RealFft {
  private readonly fft: ComplexFft;
  readonly size: number;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly mag: Float64Array;

  /** Preallocate the reusable transform and magnitude buffers. */
  constructor(size: number) {
    this.fft = new ComplexFft(size);
    this.size = size;
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.mag = new Float64Array(size / 2 + 1);
  }

  /**
   * Transform one windowed frame; returns a reused magnitude buffer.
   * Copy the result before retaining it across calls.
   */
  magnitudes(frame: Float32Array | Float64Array): Float64Array {
    const { re, im, mag, size } = this;
    const n = Math.min(frame.length, size);
    for (let i = 0; i < n; i++) {
      re[i] = frame[i];
      im[i] = 0;
    }
    for (let i = n; i < size; i++) {
      re[i] = 0;
      im[i] = 0;
    }
    this.fft.forward(re, im);
    for (let i = 0; i <= size / 2; i++) mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    return mag;
  }

  /** Power spectrum normalized by 1/N^2 so a full-scale sine maps near 0.25. */
  powerSpectrum(frame: Float32Array | Float64Array): Float64Array {
    const mag = this.magnitudes(frame);
    const norm = 1 / (this.size * this.size);
    for (let i = 0; i < mag.length; i++) mag[i] = mag[i] * mag[i] * norm;
    return mag;
  }
}

/** Next power of two at least `value`, minimum two. */
export function nextPowerOfTwo(value: number): number {
  let p = 2;
  while (p < value) p <<= 1;
  return p;
}

/** Magnitude of a real-FFT bin in dBFS using coherent-gain normalization. */
export function binMagnitudeDb(magnitude: number, fftSize: number, bin: number): number {
  const bins = fftSize / 2;
  const scale = bin === 0 || bin === bins ? 1 / fftSize : 2 / fftSize;
  return 20 * Math.log10(Math.max(magnitude * scale, 1e-10));
}

/** Frequency in Hz of bin `bin` for an FFT length and sample rate. */
export function binFrequency(bin: number, fftSize: number, sampleRate: number): number {
  return (bin * sampleRate) / fftSize;
}

/** Peak-normalize a magnitude spectrum in place into [0, 1]. */
export function normalizeSpectrum(spectrum: Float64Array): void {
  let max = 0;
  for (let i = 0; i < spectrum.length; i++) if (spectrum[i] > max) max = spectrum[i];
  if (max <= 0) return;
  for (let i = 0; i < spectrum.length; i++) spectrum[i] /= max;
}
