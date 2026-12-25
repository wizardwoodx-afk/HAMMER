/**
 * Voice DSP: voice activity detector.
 *
 * A hybrid detector combining three cheap channels:
 *   1. frame RMS in dBFS against an adaptive percentile noise floor (SNR),
 *   2. zero-crossing rate supporting the voiced decision,
 *   3. a hysteresis state machine with attack confirmation and hangover hold.
 * Frames and the injected clock are supplied by the caller; events are
 * returned for the caller to route.
 */
import { ValidationError } from '../../shared/errors';
import type { VadConfig } from '../config';
import type { VadEvent, VadEventKind, VadFrameResult, VadState } from '../types';
import { measureLevels } from './pcm';

/** Rolling-percentile noise-floor estimator with asymmetric adaptation. */
export class NoiseFloorTracker {
  private readonly windowSize: number;
  private readonly energiesDb: number[] = [];
  private readonly tauUpPerFrame: number;
  private readonly tauDownPerFrame: number;
  private currentFloorDbfs = -60;
  private readonly percentile: number;

  /** Convert millis time constants into per-frame smoothing factors. */
  constructor(options: {
    readonly windowMs: number;
    readonly hopMs: number;
    readonly percentile: number;
    readonly tauUpMs: number;
    readonly tauDownMs: number;
  }) {
    this.windowSize = Math.max(16, Math.round(options.windowMs / Math.max(1, options.hopMs)));
    this.percentile = options.percentile;
    this.tauUpPerFrame = 1 - Math.exp(-options.hopMs / Math.max(1, options.tauUpMs));
    this.tauDownPerFrame = 1 - Math.exp(-options.hopMs / Math.max(1, options.tauDownMs));
  }

  /** Current floor estimate in dBFS. */
  get floorDbfs(): number {
    return this.currentFloorDbfs;
  }

  /** Feed one frame energy and return the updated floor. */
  observe(frameEnergyDbfs: number): number {
    this.energiesDb.push(frameEnergyDbfs);
    if (this.energiesDb.length > this.windowSize) this.energiesDb.shift();
    const sorted = [...this.energiesDb].sort((a, b) => a - b);
    const rank = (this.percentile / 100) * (sorted.length - 1);
    const low = Math.floor(rank);
    const high = Math.ceil(rank);
    const target = low === high
      ? sorted[low]
      : sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
    const alpha = target < this.currentFloorDbfs ? this.tauDownPerFrame : this.tauUpPerFrame;
    this.currentFloorDbfs += (target - this.currentFloorDbfs) * alpha;
    return this.currentFloorDbfs;
  }

  /** Reset for a fresh session. */
  reset(): void {
    this.energiesDb.length = 0;
    this.currentFloorDbfs = -60;
  }
}

/** The hybrid VAD. Feed one hop-stepped frame per call. */
export class VoiceActivityDetector {
  private readonly config: VadConfig;
  private readonly hopMs: number;
  private readonly noiseFloor: NoiseFloorTracker;
  private state: VadState = 'silence';
  private frameIndex = 0;
  private armFramesRemaining = 0;
  private voicedFramesInUtterance = 0;
  private lastProbability = 0;

  /** Validate hysteresis bounds and initialize the noise-floor tracker. */
  constructor(config: VadConfig, hopMs: number) {
    if (config.offsetSnrDb >= config.onsetSnrDb) {
      throw new ValidationError('voice.vad.bad_hysteresis', 'offsetSnrDb must be < onsetSnrDb');
    }
    this.config = config;
    this.hopMs = hopMs;
    this.noiseFloor = new NoiseFloorTracker({
      windowMs: 2_000,
      hopMs,
      percentile: config.noisePercentile,
      tauUpMs: config.noiseFloorTauUpMs,
      tauDownMs: config.noiseFloorTauDownMs
    });
  }

  /** Current hysteresis state. */
  get vadState(): VadState {
    return this.state;
  }

  /** Monotonic frame counter (pre-increment value). */
  get currentFrameIndex(): number {
    return this.frameIndex;
  }

  /** Voiced frames in the current open utterance. */
  get voicedFrameCount(): number {
    return this.voicedFramesInUtterance;
  }

  /** Last computed voicing probability. */
  get probability(): number {
    return this.lastProbability;
  }

  /** Current adaptive noise floor in dBFS. */
  get currentNoiseFloorDbfs(): number {
    return this.noiseFloor.floorDbfs;
  }

  /** Reset the detector for a new session. */
  reset(): void {
    this.state = 'silence';
    this.frameIndex = 0;
    this.armFramesRemaining = 0;
    this.voicedFramesInUtterance = 0;
    this.lastProbability = 0;
    this.noiseFloor.reset();
  }

  /** Process one frame; returns the measurement and at most one event. */
  process(frame: Float32Array, _sampleRate: number): { result: VadFrameResult; event: VadEvent | null } {
    const levels = measureLevels(frame);
    const floor = this.noiseFloor.observe(levels.rmsDbfs);
    const snrDb = levels.rmsDbfs - floor;

    const zcr = levels.zcr;
    const inSpeechBand = zcr >= this.config.zcrLow && zcr <= this.config.zcrHigh;
    const midpoint = (this.config.onsetSnrDb + this.config.offsetSnrDb) / 2;
    const snrScore = 1 / (1 + Math.exp(-(snrDb - midpoint)));
    const zcrDamp = inSpeechBand ? 1 : 1 - this.config.zcrWeight;
    const probability = Math.max(0, Math.min(1, snrScore * zcrDamp));
    this.lastProbability = probability;

    const energyAboveOnset = snrDb >= this.config.onsetSnrDb;
    const energyBelowOffset = snrDb < this.config.offsetSnrDb;
    const attackFrames = Math.max(1, Math.round(this.config.attackMs / this.hopMs));
    const hangoverFrames = Math.max(1, Math.round(this.config.hangoverMs / this.hopMs));
    let event: VadEvent | null = null;

    switch (this.state) {
      case 'silence':
        if (energyAboveOnset) {
          this.state = 'attack';
          this.armFramesRemaining = attackFrames;
        }
        break;
      case 'attack':
        if (!energyAboveOnset) {
          this.state = 'silence';
          this.armFramesRemaining = 0;
        } else {
          this.armFramesRemaining -= 1;
          if (this.armFramesRemaining <= 0) {
            this.state = 'speech';
            this.voicedFramesInUtterance = 0;
            event = this.buildEvent('speech-start', this.currentFrameIndex, levels.rmsDbfs, snrDb);
          }
        }
        break;
      case 'speech':
        this.voicedFramesInUtterance += 1;
        if (energyBelowOffset) {
          this.state = 'hangover';
          this.armFramesRemaining = hangoverFrames;
        }
        break;
      case 'hangover':
        if (energyAboveOnset) {
          this.state = 'speech';
          this.voicedFramesInUtterance += 1;
          this.armFramesRemaining = 0;
        } else if (energyBelowOffset) {
          this.armFramesRemaining -= 1;
          if (this.armFramesRemaining <= 0) {
            this.state = 'silence';
            event = this.buildEvent('speech-end', this.currentFrameIndex, levels.rmsDbfs, snrDb);
          }
        } else {
          this.armFramesRemaining = Math.max(this.armFramesRemaining, 1);
        }
        break;
    }

    this.frameIndex += 1;
    const result: VadFrameResult = {
      frameIndex: this.frameIndex,
      voiced: this.state === 'speech' || (this.state === 'hangover' && this.armFramesRemaining === hangoverFrames),
      state: this.state,
      energyDbfs: levels.rmsDbfs,
      noiseFloorDbfs: floor,
      snrDb,
      zcr,
      probability
    };
    return { result, event };
  }

  /** Build a transition event with voiced-duration bookkeeping. */
  private buildEvent(kind: VadEventKind, frameIndex: number, energyDbfs: number, snrDb: number): VadEvent {
    const voicedMs = kind === 'speech-end' ? this.voicedFramesInUtterance * this.hopMs : 0;
    if (kind === 'speech-end') this.voicedFramesInUtterance = 0;
    return {
      kind,
      frameIndex,
      atMs: frameIndex * this.hopMs,
      energyDbfs,
      snrDb,
      voicedMs
    };
  }
}
