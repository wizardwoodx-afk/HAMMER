/**
 * Voice DSP: utterance segmentation.
 *
 * Turns VAD frame decisions into closed utterance descriptors with pre-roll,
 * silence endpointing, a maximum-duration cap, a minimum-duration gate, and
 * barge-in classification while playback is active. All audio stays in
 * memory and is returned to the caller; nothing is written or played.
 */
import type { SegmenterConfig } from '../config';
import type { BargeInEvent, OfflineSegment, UtteranceSegment, VadEvent, VadFrameResult } from '../types';
import { measureLevels, PcmRingBuffer, durationMs as pcmDurationMs } from './pcm';

/** Injected id factory and clock for segment descriptors. */
export interface SegmenterDeps {
  readonly newId: (prefix: string) => string;
  readonly now: () => number;
}

/** Streaming utterance segmenter driven by VAD results. */
export class UtteranceSegmenter {
  private readonly config: SegmenterConfig;
  private readonly deps: SegmenterDeps;
  private readonly sampleRate: number;
  private readonly hopSamples: number;
  private readonly preRoll: PcmRingBuffer;
  private open: Float32Array[] = [];
  private openSamples = 0;
  private capturing = false;
  private silenceFrames = 0;
  private voicedFramesInOpen = 0;
  private totalFramesInOpen = 0;
  private peakDbfsInOpen = -120;
  private startWallMs: number | null = null;
  private startFrameIndex = 0;
  private lastFrameIndex = 0;
  private playbackActive = false;
  private playbackStartedMs = 0;
  private bargeInFrames = 0;
  private truncated = false;

  /** Allocate the pre-roll ring from the configured duration and sample rate. */
  constructor(config: SegmenterConfig, sampleRate: number, hopMs: number, deps: SegmenterDeps) {
    this.config = config;
    this.deps = deps;
    this.sampleRate = sampleRate;
    this.hopSamples = Math.max(1, Math.round((hopMs * sampleRate) / 1000));
    const preRollSamples = Math.round((config.preRollMs * sampleRate) / 1000);
    this.preRoll = new PcmRingBuffer(Math.max(this.hopSamples * 2, preRollSamples));
  }

  /** Whether an utterance is currently open. */
  get isCapturing(): boolean {
    return this.capturing;
  }

  /** Whether the playback gate is active. */
  get isPlaybackActive(): boolean {
    return this.playbackActive;
  }

  /** Last frame index seen by the segmenter. */
  get lastSeenFrame(): number {
    return this.lastFrameIndex;
  }

  /** First frame index captured by the open segment. */
  get openStartFrame(): number {
    return this.startFrameIndex;
  }

  /** Discard open capture state; the pre-roll keeps running. */
  reset(): void {
    this.open = [];
    this.openSamples = 0;
    this.capturing = false;
    this.silenceFrames = 0;
    this.voicedFramesInOpen = 0;
    this.totalFramesInOpen = 0;
    this.peakDbfsInOpen = -120;
    this.startWallMs = null;
    this.startFrameIndex = 0;
    this.bargeInFrames = 0;
    this.truncated = false;
  }

  /** Open or close the playback gate for barge-in classification. */
  notifyPlayback(active: boolean): void {
    if (active && !this.playbackActive) {
      this.playbackStartedMs = this.deps.now();
      this.bargeInFrames = 0;
    }
    this.playbackActive = active;
  }

  /**
   * Feed one frame with its VAD measurement and transition event.
   * Returns a closed segment and/or a barge-in event when one fires.
   */
  process(
    frame: Float32Array,
    vadResult: VadFrameResult,
    vadEvent: VadEvent | null = null
  ): { segment: UtteranceSegment | null; bargeIn: BargeInEvent | null } {
    this.lastFrameIndex = vadResult.frameIndex;
    let bargeIn: BargeInEvent | null = null;

    if (!this.capturing) {
      this.preRoll.push(frame);
    } else {
      this.open.push(frame);
      this.openSamples += frame.length;
      this.totalFramesInOpen += 1;
      if (vadResult.voiced) this.voicedFramesInOpen += 1;
      const levels = measureLevels(frame);
      if (levels.peakDbfs > this.peakDbfsInOpen) this.peakDbfsInOpen = levels.peakDbfs;
    }

    if (this.playbackActive && vadResult.voiced && vadResult.state === 'speech') {
      this.bargeInFrames += 1;
      const bargeInVoicedMs = this.bargeInFrames * (this.hopSamples / this.sampleRate) * 1000;
      if (bargeInVoicedMs >= this.config.bargeInMinMs) {
        bargeIn = {
          atMs: this.deps.now(),
          speakingForMs: this.playbackStartedMs > 0 ? this.deps.now() - this.playbackStartedMs : 0,
          energyDbfs: vadResult.energyDbfs,
          snrDb: vadResult.snrDb,
          probability: vadResult.probability,
          strong: vadResult.snrDb >= this.config.bargeInSnrDb
        };
        this.bargeInFrames = 0;
      }
    }

    if (!this.capturing) {
      if (vadEvent?.kind === 'speech-start') this.beginCapture(vadEvent.frameIndex);
      return { segment: null, bargeIn };
    }

    const openMs = pcmDurationMs(this.openSamples, this.sampleRate);
    if (vadEvent?.kind === 'speech-start') {
      this.silenceFrames = 0;
    } else if (!vadResult.voiced) {
      this.silenceFrames += 1;
    } else {
      this.silenceFrames = 0;
    }

    const silenceMs = (this.silenceFrames * this.hopSamples / this.sampleRate) * 1000;
    const shouldEndpoint = this.silenceFrames > 0 && silenceMs >= this.config.silenceTimeoutMs;
    const shouldForceFlush = openMs >= this.config.maxUtteranceMs;
    if (shouldForceFlush) this.truncated = true;

    let segment: UtteranceSegment | null = null;
    if (shouldEndpoint || shouldForceFlush) {
      segment = this.closeSegment(vadEvent?.frameIndex ?? this.lastFrameIndex, shouldForceFlush);
    }
    return { segment, bargeIn };
  }

  /** Force-close the open segment immediately. */
  flush(reason: 'barge-in' | 'dispose' | 'timeout'): UtteranceSegment | null {
    if (!this.capturing) return null;
    return this.closeSegment(this.lastFrameIndex, reason !== 'barge-in');
  }

  /** Discard the pre-roll buffer without emitting a segment. */
  discardPreRoll(): void {
    this.preRoll.clear();
  }

  /** Seed the open buffer with pre-roll audio. */
  private beginCapture(speechStartFrame: number): void {
    this.capturing = true;
    this.silenceFrames = 0;
    this.voicedFramesInOpen = 0;
    this.totalFramesInOpen = 0;
    this.peakDbfsInOpen = -120;
    this.truncated = false;
    this.startFrameIndex = speechStartFrame;
    this.startWallMs = this.deps.now();
    const preRollAudio = this.preRoll.drain();
    this.open = preRollAudio.length > 0 ? [preRollAudio] : [];
    this.openSamples = preRollAudio.length;
  }

  /** Close the open segment, dropping it when below the minimum duration. */
  private closeSegment(endFrame: number, truncated: boolean): UtteranceSegment | null {
    this.capturing = false;
    const audio = this.open;
    this.open = [];
    const sampleCount = this.openSamples;
    this.openSamples = 0;
    const duration = pcmDurationMs(sampleCount, this.sampleRate);
    if (duration < this.config.minUtteranceMs) return null;

    const merged = new Float32Array(sampleCount);
    let offset = 0;
    for (const part of audio) {
      merged.set(part, offset);
      offset += part.length;
    }
    const levels = measureLevels(merged);
    return {
      id: this.deps.newId('seg'),
      pcm: merged,
      sampleRate: this.sampleRate,
      startMs: this.startWallMs,
      endMs: this.deps.now(),
      durationMs: duration,
      preRollMs: pcmDurationMs(Math.max(0, sampleCount - this.voicedFramesInOpen * this.hopSamples), this.sampleRate),
      peakDbfs: this.peakDbfsInOpen === -120 ? levels.peakDbfs : Math.max(this.peakDbfsInOpen, levels.peakDbfs),
      rmsDbfs: levels.rmsDbfs,
      voicedRatio: this.totalFramesInOpen > 0 ? this.voicedFramesInOpen / this.totalFramesInOpen : 0,
      truncated: truncated || this.truncated,
      bargeIn: false
    };
  }
}

/** Pure batch segmentation over a whole Float32Array buffer. */
export function segmentOffline(
  samples: Float32Array,
  sampleRate: number,
  options: {
    readonly frameMs: number;
    readonly onsetSnrDb: number;
    readonly minSegmentMs: number;
    readonly mergeGapMs: number;
  }
): readonly OfflineSegment[] {
  const frameSamples = Math.max(1, Math.round((options.frameMs * sampleRate) / 1000));
  const energies: number[] = [];
  for (let start = 0; start + frameSamples <= samples.length; start += frameSamples) {
    let sumSquares = 0;
    for (let i = 0; i < frameSamples; i++) {
      const v = samples[start + i];
      sumSquares += v * v;
    }
    const rms = Math.sqrt(sumSquares / frameSamples);
    energies.push(Math.max(-120, 20 * Math.log10(Math.max(rms, 1e-6))));
  }
  if (energies.length === 0) return [];
  const sorted = [...energies].sort((a, b) => a - b);
  const floor = sorted[Math.floor(0.2 * (sorted.length - 1))];
  const ceiling = sorted[Math.floor(0.9 * (sorted.length - 1))];
  const threshold = floor + Math.max(options.onsetSnrDb, (ceiling - floor) * 0.25);

  interface Region {
    start: number;
    end: number;
    rms: number[];
  }
  const raw: Region[] = [];
  let open: Region | null = null;
  for (let i = 0; i < energies.length; i++) {
    if (energies[i] >= threshold) {
      if (open === null) open = { start: i, end: i, rms: [energies[i]] };
      else {
        open.end = i;
        open.rms.push(energies[i]);
      }
    } else if (open !== null) {
      raw.push(open);
      open = null;
    }
  }
  if (open !== null) raw.push(open);

  const gapFrames = Math.round(options.mergeGapMs / options.frameMs);
  const merged: Region[] = [];
  for (const region of raw) {
    const last = merged[merged.length - 1];
    if (last !== undefined && region.start - last.end <= gapFrames) {
      last.end = region.end;
      last.rms.push(...region.rms);
    } else {
      merged.push({ ...region, rms: [...region.rms] });
    }
  }
  return merged
    .filter((region) => (region.end - region.start + 1) * options.frameMs >= options.minSegmentMs)
    .map((region) => {
      const meanRms = region.rms.reduce((acc, v) => acc + v, 0) / region.rms.length;
      return {
        startMs: region.start * options.frameMs,
        endMs: (region.end + 1) * options.frameMs,
        durationMs: (region.end - region.start + 1) * options.frameMs,
        rmsDbfs: meanRms
      };
    });
}

/** Duration in millis of a sample count at a sample rate. */
export const segmentDurationMs = pcmDurationMs;
