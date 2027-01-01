/**
 * Voice module configuration.
 *
 * Defaults are frozen and conservative so the front-end boots safe on first
 * use. `resolveVoiceConfig` merges a partial over them with clamps: a bad
 * value (zero frame size, hop larger than frame) falls back to a safe bound
 * instead of wedging a numeric stage. Every tunable carries a short note on
 * the tradeoff it encodes.
 */
import { msToSamples } from './types';

/** Energy and zero-crossing hybrid VAD tuning. */
export interface VadConfig {
  /** SNR above the adaptive floor required to enter speech. */
  readonly onsetSnrDb: number;
  /** SNR below which speech exits — lower than onset for hysteresis. */
  readonly offsetSnrDb: number;
  readonly zcrLow: number;
  readonly zcrHigh: number;
  readonly zcrWeight: number;
  readonly noisePercentile: number;
  readonly noiseFloorTauUpMs: number;
  readonly noiseFloorTauDownMs: number;
  readonly attackMs: number;
  readonly hangoverMs: number;
}

/** Endpointing, pre-roll, and utterance caps. */
export interface SegmenterConfig {
  readonly preRollMs: number;
  readonly silenceTimeoutMs: number;
  readonly maxUtteranceMs: number;
  readonly minUtteranceMs: number;
  readonly bargeInMinMs: number;
  readonly bargeInSnrDb: number;
}

/** Two-stage mel-template plus DTW wake tuning. */
export interface WakeConfig {
  readonly stage1Threshold: number;
  readonly stage2Threshold: number;
  readonly dtwBandFraction: number;
  readonly refractoryMs: number;
  readonly maxTemplatesPerPhrase: number;
  readonly minEnrollmentMs: number;
  readonly maxEnrollmentMs: number;
  readonly requiredForCapture: boolean;
}

/** Listening-session lease durations. */
export interface SessionPolicyConfig {
  readonly armedTimeoutMs: number;
  readonly captureMaxMs: number;
  readonly transcribeTimeoutMs: number;
  readonly actTimeoutMs: number;
  readonly confirmationWindowMs: number;
  readonly reArmAfterSpeakMs: number;
}

/** Grammar matcher tuning and confirmation vocabulary. */
export interface GrammarConfig {
  readonly fuzzyDistance: number;
  readonly matchThreshold: number;
  readonly confirmPhrases: readonly string[];
  readonly cancelPhrases: readonly string[];
  readonly maxIntents: number;
}

/** Consent, retention, and redaction policy. */
export interface PrivacyConfig {
  readonly consentRequired: boolean;
  readonly userConsent: boolean;
  readonly artifactRetentionMs: number;
  readonly transcriptRetentionMs: number;
  readonly redactPii: boolean;
  readonly maxArtifactBytes: number;
}

/** TTS chunk and prosody clamps. */
export interface TtsConfig {
  readonly maxChunkChars: number;
  readonly maxChunkSentences: number;
  readonly minRate: number;
  readonly maxRate: number;
  readonly minPitchSemitones: number;
  readonly maxPitchSemitones: number;
  readonly minVolumeDb: number;
  readonly maxVolumeDb: number;
  readonly defaultVoiceId: string;
}

/** Assembled voice configuration. The sample rate is injected, not detected. */
export interface VoiceConfig {
  readonly sampleRate: number;
  readonly frameMs: number;
  readonly hopMs: number;
  readonly vad: VadConfig;
  readonly segments: SegmenterConfig;
  readonly wake: WakeConfig;
  readonly session: SessionPolicyConfig;
  readonly grammar: GrammarConfig;
  readonly privacy: PrivacyConfig;
  readonly tts: TtsConfig;
}

/** Frame geometry the DSP stages share. */
export const DEFAULT_VOICE_FRAME = Object.freeze({
  sampleRate: 16_000,
  frameMs: 32,
  hopMs: 16
});

/** Production defaults: 16 kHz telephony voice band. */
export const DEFAULT_VOICE_CONFIG: Readonly<VoiceConfig> = Object.freeze({
  sampleRate: DEFAULT_VOICE_FRAME.sampleRate,
  frameMs: DEFAULT_VOICE_FRAME.frameMs,
  hopMs: DEFAULT_VOICE_FRAME.hopMs,
  vad: Object.freeze({
    onsetSnrDb: 10,
    offsetSnrDb: 6,
    zcrLow: 0.02,
    zcrHigh: 0.45,
    zcrWeight: 0.25,
    noisePercentile: 20,
    noiseFloorTauUpMs: 1500,
    noiseFloorTauDownMs: 300,
    attackMs: 96,
    hangoverMs: 384
  }),
  segments: Object.freeze({
    preRollMs: 320,
    silenceTimeoutMs: 700,
    maxUtteranceMs: 15_000,
    minUtteranceMs: 180,
    bargeInMinMs: 200,
    bargeInSnrDb: 12
  }),
  wake: Object.freeze({
    stage1Threshold: 0.55,
    stage2Threshold: 0.62,
    dtwBandFraction: 0.25,
    refractoryMs: 2000,
    maxTemplatesPerPhrase: 3,
    minEnrollmentMs: 300,
    maxEnrollmentMs: 2500,
    requiredForCapture: true
  }),
  session: Object.freeze({
    armedTimeoutMs: 12_000,
    captureMaxMs: 20_000,
    transcribeTimeoutMs: 15_000,
    actTimeoutMs: 30_000,
    confirmationWindowMs: 8_000,
    reArmAfterSpeakMs: 400
  }),
  grammar: Object.freeze({
    fuzzyDistance: 1,
    matchThreshold: 0.6,
    confirmPhrases: Object.freeze(['confirm', 'confirmed', 'yes do it', 'do it', 'go ahead']),
    cancelPhrases: Object.freeze(['cancel', 'never mind', 'nevermind', 'forget it', 'stop']),
    maxIntents: 256
  }),
  privacy: Object.freeze({
    consentRequired: true,
    userConsent: false,
    artifactRetentionMs: 24 * 60 * 60 * 1000,
    transcriptRetentionMs: 30 * 24 * 60 * 60 * 1000,
    redactPii: true,
    maxArtifactBytes: 8_000_000
  }),
  tts: Object.freeze({
    maxChunkChars: 220,
    maxChunkSentences: 4,
    minRate: 0.5,
    maxRate: 2.5,
    minPitchSemitones: -12,
    maxPitchSemitones: 12,
    minVolumeDb: -18,
    maxVolumeDb: 6,
    defaultVoiceId: 'voice.default'
  })
});

/** Frame and hop sizes in samples plus the FFT size, derived from defaults. */
export const VOICE_FRAME_SAMPLES: Readonly<{ frame: number; hop: number; fft: number }> = Object.freeze({
  frame: msToSamples(DEFAULT_VOICE_FRAME.frameMs, DEFAULT_VOICE_FRAME.sampleRate),
  hop: msToSamples(DEFAULT_VOICE_FRAME.hopMs, DEFAULT_VOICE_FRAME.sampleRate),
  fft: 512
});

/** Clamp a numeric field into a safe range with a fallback. */
function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function boolField(group: unknown, key: string, fallback: boolean): boolean {
  if (typeof group !== 'object' || group === null) return fallback;
  const value = (group as Record<string, unknown>)[key];
  return typeof value === 'boolean' ? value : fallback;
}

function numField(group: unknown, key: string): unknown {
  if (typeof group !== 'object' || group === null) return undefined;
  return (group as Record<string, unknown>)[key];
}

function strField(group: unknown, key: string): string | undefined {
  if (typeof group !== 'object' || group === null) return undefined;
  const value = (group as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function cleanList(value: unknown, fallback: readonly string[]): readonly string[] {
  if (!Array.isArray(value)) return fallback;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0) seen.add(item.trim());
  }
  return [...seen];
}

/**
 * Merge a partial configuration over the defaults, clamping every field.
 * Structurally invalid fields fall back rather than throw: a misconfigured
 * front-end must still boot, just inside safe bounds.
 */
export function resolveVoiceConfig(partial?: Partial<VoiceConfig>): VoiceConfig {
  const d = DEFAULT_VOICE_CONFIG;
  if (partial === undefined) return d;

  const sampleRate = Math.round(clampNumber(partial.sampleRate, 8_000, 96_000, d.sampleRate));
  const frameMs = clampNumber(partial.frameMs, 10, 100, d.frameMs);
  const hopMs = clampNumber(partial.hopMs, 5, frameMs, d.hopMs);

  return {
    sampleRate,
    frameMs,
    hopMs,
    vad: {
      onsetSnrDb: clampNumber(numField(partial.vad, 'onsetSnrDb'), 3, 30, d.vad.onsetSnrDb),
      offsetSnrDb: clampNumber(numField(partial.vad, 'offsetSnrDb'), 1, 25, d.vad.offsetSnrDb),
      zcrLow: clampNumber(numField(partial.vad, 'zcrLow'), 0, 0.2, d.vad.zcrLow),
      zcrHigh: clampNumber(numField(partial.vad, 'zcrHigh'), 0.1, 0.9, d.vad.zcrHigh),
      zcrWeight: clampNumber(numField(partial.vad, 'zcrWeight'), 0, 0.5, d.vad.zcrWeight),
      noisePercentile: clampNumber(numField(partial.vad, 'noisePercentile'), 5, 40, d.vad.noisePercentile),
      noiseFloorTauUpMs: clampNumber(numField(partial.vad, 'noiseFloorTauUpMs'), 200, 10_000, d.vad.noiseFloorTauUpMs),
      noiseFloorTauDownMs: clampNumber(numField(partial.vad, 'noiseFloorTauDownMs'), 100, 10_000, d.vad.noiseFloorTauDownMs),
      attackMs: clampNumber(numField(partial.vad, 'attackMs'), 16, 1_000, d.vad.attackMs),
      hangoverMs: clampNumber(numField(partial.vad, 'hangoverMs'), 16, 2_000, d.vad.hangoverMs)
    },
    segments: {
      preRollMs: clampNumber(numField(partial.segments, 'preRollMs'), 0, 2_000, d.segments.preRollMs),
      silenceTimeoutMs: clampNumber(numField(partial.segments, 'silenceTimeoutMs'), 200, 5_000, d.segments.silenceTimeoutMs),
      maxUtteranceMs: clampNumber(numField(partial.segments, 'maxUtteranceMs'), 1_000, 120_000, d.segments.maxUtteranceMs),
      minUtteranceMs: clampNumber(numField(partial.segments, 'minUtteranceMs'), 50, 2_000, d.segments.minUtteranceMs),
      bargeInMinMs: clampNumber(numField(partial.segments, 'bargeInMinMs'), 50, 2_000, d.segments.bargeInMinMs),
      bargeInSnrDb: clampNumber(numField(partial.segments, 'bargeInSnrDb'), 3, 30, d.segments.bargeInSnrDb)
    },
    wake: {
      stage1Threshold: clampNumber(numField(partial.wake, 'stage1Threshold'), 0.2, 0.95, d.wake.stage1Threshold),
      stage2Threshold: clampNumber(numField(partial.wake, 'stage2Threshold'), 0.3, 0.98, d.wake.stage2Threshold),
      dtwBandFraction: clampNumber(numField(partial.wake, 'dtwBandFraction'), 0.05, 0.5, d.wake.dtwBandFraction),
      refractoryMs: clampNumber(numField(partial.wake, 'refractoryMs'), 0, 30_000, d.wake.refractoryMs),
      maxTemplatesPerPhrase: Math.round(clampNumber(numField(partial.wake, 'maxTemplatesPerPhrase'), 1, 10, d.wake.maxTemplatesPerPhrase)),
      minEnrollmentMs: clampNumber(numField(partial.wake, 'minEnrollmentMs'), 150, 5_000, d.wake.minEnrollmentMs),
      maxEnrollmentMs: clampNumber(numField(partial.wake, 'maxEnrollmentMs'), 500, 10_000, d.wake.maxEnrollmentMs),
      requiredForCapture: boolField(partial.wake, 'requiredForCapture', d.wake.requiredForCapture)
    },
    session: {
      armedTimeoutMs: clampNumber(numField(partial.session, 'armedTimeoutMs'), 1_000, 300_000, d.session.armedTimeoutMs),
      captureMaxMs: clampNumber(numField(partial.session, 'captureMaxMs'), 2_000, 300_000, d.session.captureMaxMs),
      transcribeTimeoutMs: clampNumber(numField(partial.session, 'transcribeTimeoutMs'), 1_000, 120_000, d.session.transcribeTimeoutMs),
      actTimeoutMs: clampNumber(numField(partial.session, 'actTimeoutMs'), 1_000, 600_000, d.session.actTimeoutMs),
      confirmationWindowMs: clampNumber(numField(partial.session, 'confirmationWindowMs'), 2_000, 120_000, d.session.confirmationWindowMs),
      reArmAfterSpeakMs: clampNumber(numField(partial.session, 'reArmAfterSpeakMs'), 0, 30_000, d.session.reArmAfterSpeakMs)
    },
    grammar: {
      fuzzyDistance: Math.round(clampNumber(partial.grammar?.fuzzyDistance, 0, 3, d.grammar.fuzzyDistance)),
      matchThreshold: clampNumber(partial.grammar?.matchThreshold, 0.3, 0.95, d.grammar.matchThreshold),
      confirmPhrases: cleanList(partial.grammar?.confirmPhrases, d.grammar.confirmPhrases),
      cancelPhrases: cleanList(partial.grammar?.cancelPhrases, d.grammar.cancelPhrases),
      maxIntents: Math.round(clampNumber(partial.grammar?.maxIntents, 4, 2_000, d.grammar.maxIntents))
    },
    privacy: {
      consentRequired: boolField(partial.privacy, 'consentRequired', d.privacy.consentRequired),
      userConsent: boolField(partial.privacy, 'userConsent', d.privacy.userConsent),
      artifactRetentionMs: clampNumber(numField(partial.privacy, 'artifactRetentionMs'), 60_000, 365 * 24 * 60 * 60 * 1000, d.privacy.artifactRetentionMs),
      transcriptRetentionMs: clampNumber(numField(partial.privacy, 'transcriptRetentionMs'), 60_000, 10 * 365 * 24 * 60 * 60 * 1000, d.privacy.transcriptRetentionMs),
      redactPii: boolField(partial.privacy, 'redactPii', d.privacy.redactPii),
      maxArtifactBytes: Math.round(clampNumber(numField(partial.privacy, 'maxArtifactBytes'), 100_000, 128_000_000, d.privacy.maxArtifactBytes))
    },
    tts: {
      maxChunkChars: Math.round(clampNumber(numField(partial.tts, 'maxChunkChars'), 40, 4_000, d.tts.maxChunkChars)),
      maxChunkSentences: Math.round(clampNumber(numField(partial.tts, 'maxChunkSentences'), 1, 20, d.tts.maxChunkSentences)),
      minRate: clampNumber(numField(partial.tts, 'minRate'), 0.25, 1, d.tts.minRate),
      maxRate: clampNumber(numField(partial.tts, 'maxRate'), 1, 4, d.tts.maxRate),
      minPitchSemitones: clampNumber(numField(partial.tts, 'minPitchSemitones'), -24, 0, d.tts.minPitchSemitones),
      maxPitchSemitones: clampNumber(numField(partial.tts, 'maxPitchSemitones'), 0, 24, d.tts.maxPitchSemitones),
      minVolumeDb: clampNumber(numField(partial.tts, 'minVolumeDb'), -40, 0, d.tts.minVolumeDb),
      maxVolumeDb: clampNumber(numField(partial.tts, 'maxVolumeDb'), 0, 18, d.tts.maxVolumeDb),
      defaultVoiceId: strField(partial.tts, 'defaultVoiceId') ?? d.tts.defaultVoiceId
    }
  };
}
