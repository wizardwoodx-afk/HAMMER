/**
 * Voice DSP: analysis windows and framing.
 *
 * A tapered window trades a little bandwidth for much less spectral leakage
 * than a raw rectangular frame. All generators return a fresh array so a
 * window can be shared across front-ends without aliasing.
 */

/** Periodic Hann window. */
export function hannWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  return w;
}

/** Hamming window with a raised floor. */
export function hammingWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / size);
  return w;
}

/** Blackman window — the mel front-end default. */
export function blackmanWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / size) + 0.08 * Math.cos((4 * Math.PI * i) / size);
  }
  return w;
}

/** Blackman-Harris window with very low sidelobes. */
export function blackmanHarrisWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const x = (2 * Math.PI * i) / size;
    w[i] = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x);
  }
  return w;
}

/** Bartlett (triangular) window. */
export function bartlettWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  const half = (size - 1) / 2;
  for (let i = 0; i < size; i++) w[i] = 1 - Math.abs((i - half) / half);
  return w;
}

/** Kaiser window with shape parameter beta. */
export function kaiserWindow(size: number, beta: number): Float64Array {
  const w = new Float64Array(size);
  const denom = besselI0(beta);
  for (let i = 0; i < size; i++) {
    const t = (2 * i) / (size - 1) - 1;
    const r = beta * Math.sqrt(Math.max(0, 1 - t * t));
    w[i] = besselI0(r) / denom;
  }
  return w;
}

/** Modified Bessel function of the first kind, order zero (series). */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 24; k++) {
    term *= (x / 2) / k;
    const contribution = term * term;
    sum += contribution;
    if (contribution < 1e-14 * sum) break;
  }
  return sum;
}

/** Window names accepted by string-typed configuration. */
export type WindowName = 'hann' | 'hamming' | 'blackman' | 'blackman-harris' | 'bartlett' | 'kaiser6';

/** All supported window names. */
export const WINDOW_NAMES: readonly WindowName[] = Object.freeze([
  'hann',
  'hamming',
  'blackman',
  'blackman-harris',
  'bartlett',
  'kaiser6'
]);

/** Look up a window generator by name. */
export function makeWindow(name: WindowName, size: number): Float64Array {
  switch (name) {
    case 'hann':
      return hannWindow(size);
    case 'hamming':
      return hammingWindow(size);
    case 'blackman':
      return blackmanWindow(size);
    case 'blackman-harris':
      return blackmanHarrisWindow(size);
    case 'bartlett':
      return bartlettWindow(size);
    case 'kaiser6':
      return kaiserWindow(size, 6);
  }
}

/** Frame a signal into overlapping, windowed frames. */
export function frameSignal(
  signal: Float32Array | Float64Array,
  window: Float64Array,
  hop: number
): readonly Float64Array[] {
  const frameSize = window.length;
  const frames: Float64Array[] = [];
  for (let start = 0; start + frameSize <= signal.length; start += hop) {
    const frame = new Float64Array(frameSize);
    for (let i = 0; i < frameSize; i++) frame[i] = signal[start + i] * window[i];
    frames.push(frame);
  }
  return frames;
}

/** Overlap-add windowed frames into a signal of the requested length. */
export function overlapAdd(frames: readonly Float64Array[], hop: number, outputLength: number): Float64Array {
  const out = new Float64Array(Math.max(0, outputLength));
  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    const start = f * hop;
    for (let i = 0; i < frame.length && start + i < out.length; i++) out[start + i] += frame[i];
  }
  return out;
}

/** Coherent gain of a window, used to normalize mel energy scales. */
export function windowCoherentGain(window: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < window.length; i++) sum += window[i];
  return sum / window.length;
}

/** Effective noise bandwidth of a window, in FFT bins. */
export function windowEnbw(window: Float64Array): number {
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < window.length; i++) {
    sum += window[i];
    sumSquares += window[i] * window[i];
  }
  const n = window.length;
  if (sumSquares === 0 || sum === 0) return 1;
  return (n * sumSquares) / (sum * sum);
}

/** Per-frame power normalization derived from a window's energy. */
export function powerSpectrumNormalization(window: Float64Array): number {
  let sumSquares = 0;
  for (let i = 0; i < window.length; i++) sumSquares += window[i] * window[i];
  return 1 / Math.max(1e-9, sumSquares);
}
