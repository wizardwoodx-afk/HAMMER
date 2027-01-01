/**
 * Voice module shared vocabulary.
 *
 * The voice module is a pure TypeScript speech front-end: numeric frames in,
 * structured descriptors out. This file defines the contracts every stage
 * speaks so the hand-offs stay typed in one place. No I/O, no environment
 * access — only value shapes and a few frozen constant tables.
 */

/** Millisecond wall-clock timestamp supplied by an injected clock. */
export type Millis = number;

/* ------------------------------------------------------------------ */
/* Audio and level contracts                                           */
/* ------------------------------------------------------------------ */

/** Byte-level PCM encodings handled at the boundary. */
export type PcmEncoding = 's16le' | 's32le' | 'f32le' | 'u8';

/** Encodings accepted at the boundary with their sample widths. */
export const PCM_SAMPLE_BYTES: Readonly<Record<PcmEncoding, number>> = Object.freeze({
  s16le: 2,
  s32le: 4,
  f32le: 4,
  u8: 1
});

/** Format descriptor for a PCM buffer. Mono is the DSP-normalized form. */
export interface AudioSpec {
  readonly sampleRate: number;
  readonly channels: number;
  readonly encoding: PcmEncoding;
}

/** Mono float32 in [-1, 1] with the rate supplied at the boundary. */
export interface MonoPcm {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly startedAtMs: Millis | null;
}

/** Frame level measurements in dBFS (0 = full scale). */
export interface LevelStats {
  readonly rmsDbfs: number;
  readonly peakDbfs: number;
  readonly crestFactorDb: number;
  /** Zero-crossing rate in crossings per sample, in [0, 1]. */
  readonly zcr: number;
}

/* ------------------------------------------------------------------ */
/* Voice activity detection                                            */
/* ------------------------------------------------------------------ */

/** Hysteresis states; attack and hangover are the smoothing arms. */
export type VadState = 'silence' | 'attack' | 'speech' | 'hangover';

/** Per-frame VAD output consumed by the segmenter and metrics. */
export interface VadFrameResult {
  readonly frameIndex: number;
  readonly voiced: boolean;
  readonly state: VadState;
  readonly energyDbfs: number;
  readonly noiseFloorDbfs: number;
  readonly snrDb: number;
  readonly zcr: number;
  readonly probability: number;
}

export type VadEventKind = 'speech-start' | 'speech-end';

/** State-transition notice emitted when the hysteresis machine crosses. */
export interface VadEvent {
  readonly kind: VadEventKind;
  readonly frameIndex: number;
  readonly atMs: Millis;
  readonly energyDbfs: number;
  readonly snrDb: number;
  readonly voicedMs: number;
}

/* ------------------------------------------------------------------ */
/* Utterance segments                                                  */
/* ------------------------------------------------------------------ */

/** One closed utterance: pre-roll through speech-end with metadata. */
export interface UtteranceSegment {
  readonly id: string;
  readonly pcm: Float32Array;
  readonly sampleRate: number;
  readonly startMs: Millis | null;
  readonly endMs: Millis | null;
  readonly durationMs: number;
  readonly preRollMs: number;
  readonly peakDbfs: number;
  readonly rmsDbfs: number;
  readonly voicedRatio: number;
  readonly truncated: boolean;
  readonly bargeIn: boolean;
}

/** Offline region description; no streaming state, no pre-roll. */
export interface OfflineSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly rmsDbfs: number;
}

/** Speech detected while playback was active. */
export interface BargeInEvent {
  readonly atMs: Millis;
  readonly speakingForMs: number;
  readonly energyDbfs: number;
  readonly snrDb: number;
  readonly probability: number;
  readonly strong: boolean;
}

/* ------------------------------------------------------------------ */
/* Wake word spotting                                                  */
/* ------------------------------------------------------------------ */

/** An enrolled phrase: normalized log-mel frames plus metadata. */
export interface WakeTemplate {
  readonly id: string;
  readonly name: string;
  readonly frames: readonly Float32Array[];
  readonly nMels: number;
  readonly hopMs: number;
  readonly sampleRate: number;
  readonly artifactId: string | null;
  readonly createdAt: Millis;
  readonly hitCount: number;
  readonly lastHitAt: Millis | null;
}

/** One two-stage spotter decision. */
export interface WakeHit {
  readonly templateId: string;
  readonly name: string;
  readonly atMs: number;
  readonly stage1Score: number;
  readonly score: number;
  readonly accepted: boolean;
}

/* ------------------------------------------------------------------ */
/* ASR contracts                                                       */
/* ------------------------------------------------------------------ */

/** One timed transcript span. */
export interface AsrSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly confidence: number;
}

/** A transcription result from any provider. */
export interface AsrResult {
  readonly text: string;
  readonly segments: readonly AsrSegment[];
  readonly language: string | null;
  readonly providerId: string;
  readonly audioDurationMs: number;
  readonly processingMs: number;
  readonly costUsd: number;
  readonly postProcessed: boolean;
}

/** Request shape for a transcription port. */
export interface AsrRequest {
  readonly pcm: Float32Array;
  readonly sampleRate: number;
  readonly language: string | null;
  readonly traceId: string | null;
}

/** Feature frames extracted for recognition/diagnostics, no provider. */
export interface AsrFeatureSet {
  readonly sampleRate: number;
  readonly nMels: number;
  readonly frameMs: number;
  readonly hopMs: number;
  readonly frameCount: number;
  readonly frames: readonly Float32Array[];
  readonly normalized: readonly Float32Array[];
  readonly stats: SegmentAudioStats;
}

/** Closed-form aggregate audio statistics for one buffer. */
export interface SegmentAudioStats {
  readonly durationMs: number;
  readonly frameCount: number;
  readonly rmsDbfsMean: number;
  readonly rmsDbfsLowP20: number;
  readonly rmsDbfsHighP90: number;
  readonly snrDb: number;
  readonly peakDbfs: number;
  readonly centroidMeanHz: number;
  readonly flatnessMean: number;
  readonly rolloff95MeanHz: number;
}

/* ------------------------------------------------------------------ */
/* TTS contracts                                                       */
/* ------------------------------------------------------------------ */

/** Speaking controls carried through markup into render jobs. */
export interface Prosody {
  readonly rate: number;
  readonly pitchSemitones: number;
  readonly volumeDb: number;
}

/** Neutral prosody preset. */
export const NEUTRAL_PROSODY: Prosody = Object.freeze({
  rate: 1,
  pitchSemitones: 0,
  volumeDb: 0
});

export type EmphasisLevel = 'reduced' | 'moderate' | 'strong';

/** All supported emphasis levels. */
export const EMPHASIS_LEVELS: readonly EmphasisLevel[] = Object.freeze([
  'reduced',
  'moderate',
  'strong'
]);

/** One parsed, prosody-annotated span of speakable text. */
export interface ProsodySpan {
  readonly text: string;
  readonly prosody: Prosody;
  readonly emphasis: EmphasisLevel | null;
  readonly breakBeforeMs: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

/** One rendered chunk in a speak queue. */
export interface SpeakChunk {
  readonly index: number;
  readonly text: string;
  readonly prosody: Prosody;
  readonly emphasis: EmphasisLevel | null;
  readonly breakBeforeMs: number;
  readonly estimatedMs: number;
}

export type SynthesisEventKind = 'break' | 'emphasis' | 'rate-change' | 'pitch-change' | 'volume-change';

/** A discrete event on the synthesis timeline. */
export interface SynthesisEvent {
  readonly kind: SynthesisEventKind;
  readonly atMs: number;
  readonly value: string;
}

/**
 * A synthesis plan, not playable audio. `requiresProvider` is always true for
 * local planning so a descriptor can never be mistaken for rendered sound.
 */
export interface SynthesizedAudioDescriptor {
  readonly requiresProvider: boolean;
  readonly sampleRate: number;
  readonly channels: number;
  readonly estimatedDurationMs: number;
  readonly chunks: readonly SpeakChunk[];
  readonly events: readonly SynthesisEvent[];
  readonly voiceId: string;
}

/** A word-to-word pronunciation substitution (the phoneme-level contract). */
export interface LexiconEntry {
  readonly match: string;
  readonly replacement: string;
  readonly regex?: boolean;
  readonly caseSensitive?: boolean;
}

/* ------------------------------------------------------------------ */
/* Grammar contracts                                                   */
/* ------------------------------------------------------------------ */

export type SlotKind = 'text' | 'number' | 'duration' | 'enum';

/** All supported slot kinds. */
export const SLOT_KIND_VALUES: readonly SlotKind[] = Object.freeze([
  'text',
  'number',
  'duration',
  'enum'
]);

/** A validated slot value extracted from a spoken span. */
export interface SlotValue {
  readonly kind: SlotKind;
  readonly text: string;
  readonly number: number | null;
  readonly enumValue: string | null;
}

/** Slot specification attached to an intent. */
export interface CommandSlotSpec {
  readonly name: string;
  readonly kind: SlotKind;
  readonly required: boolean;
  readonly enumValues: readonly string[];
  readonly pattern: string | null;
}

/** A token-template command intent. `*name` captures, `*` is a hole. */
export interface CommandIntent {
  readonly id: string;
  readonly name: string;
  readonly patterns: readonly (string | null)[];
  readonly slots: readonly CommandSlotSpec[];
  readonly destructive: boolean;
  readonly description: string;
  readonly enabled: boolean;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
}

/** A matched intent with its extracted slots and score. */
export interface CommandMatch {
  readonly intentId: string;
  readonly intentName: string;
  readonly score: number;
  readonly slots: Readonly<Record<string, SlotValue>>;
  readonly fuzzy: boolean;
  readonly destructive: boolean;
  readonly matchedPattern: number;
}

/** Named score components that explain a match. */
export interface MatchExplanation {
  readonly literalsMatched: number;
  readonly literalsTotal: number;
  readonly literalCloseness: number;
  readonly extraTokenPenalty: number;
  readonly requiredSlotsFilled: number;
  readonly requiredSlotsTotal: number;
  readonly score: number;
  readonly passed: boolean;
  readonly fuzzy: boolean;
  readonly notes: readonly string[];
}

/** A match plus its explanation. */
export type GrammarMatchResult = CommandMatch & {
  readonly explanation: MatchExplanation;
};

/** A new intent accepted by the registry. */
export interface CommandIntentDraft {
  readonly name: string;
  readonly patterns: readonly (string | null)[];
  readonly slots?: readonly CommandSlotSpec[];
  readonly destructive?: boolean;
  readonly description: string;
  readonly enabled?: boolean;
}

export type ConfirmationDecision = 'confirm' | 'cancel' | 'none';

/* ------------------------------------------------------------------ */
/* Session state machine                                               */
/* ------------------------------------------------------------------ */

export type SessionState = 'idle' | 'armed' | 'capturing' | 'transcribing' | 'acting' | 'speaking';

export type SessionTransitionReason =
  | 'start'
  | 'wake-word'
  | 'speech-start'
  | 'speech-end'
  | 'segment-ready'
  | 'transcript-ready'
  | 'action-dispatched'
  | 'speak-start'
  | 'speak-end'
  | 'barge-in'
  | 'timeout'
  | 'stop'
  | 'error'
  | 'dispose';

/** One audited state change. */
export interface SessionTransition {
  readonly sessionId: string;
  readonly from: SessionState;
  readonly to: SessionState;
  readonly reason: SessionTransitionReason;
  readonly atMs: Millis;
  readonly previousStateMs: number;
}

/** Read-only view of the machine for diagnostics. */
export interface SessionSnapshot {
  readonly id: string | null;
  readonly state: SessionState;
  readonly sinceAtMs: Millis;
  readonly utterances: number;
  readonly wakeHits: number;
  readonly bargeIns: number;
  readonly timeouts: number;
  readonly transitions: number;
  readonly lastTranscript: string | null;
  readonly pendingIntent: string | null;
  readonly captureGateOpen: boolean;
}

/* ------------------------------------------------------------------ */
/* Privacy / retention                                                 */
/* ------------------------------------------------------------------ */

export type PiiKind =
  | 'email'
  | 'phone'
  | 'card-number'
  | 'ssn-like'
  | 'api-key-like'
  | 'ipv4'
  | 'url-credential';

/** Count of redactions per PII kind. */
export type RedactionCounts = Readonly<Record<PiiKind, number>>;

/** Result of redacting a transcript. */
export interface RedactionReport {
  readonly redacted: number;
  readonly kinds: RedactionCounts;
}

/** An in-memory record with a creation timestamp, used by retention rules. */
export interface DatedRecord {
  readonly id: string;
  readonly createdAt: Millis;
  readonly byteLength?: number;
}

/** Outcome of a retention sweep over in-memory descriptors. */
export interface RetentionSweepReport {
  readonly artifactsDeleted: number;
  readonly artifactsBytesDeleted: number;
  readonly utterancesDeleted: number;
  readonly wakeTemplatesDeleted: number;
  readonly atMs: Millis;
}

/** Runtime privacy policy. */
export interface VoicePrivacyPolicy {
  readonly consentRequired: boolean;
  readonly userConsent: boolean;
  readonly artifactRetentionMs: number;
  readonly transcriptRetentionMs: number;
  readonly redactPii: boolean;
  readonly maxArtifactBytes: number;
}

/** Result of the fail-closed capture gate. */
export type CaptureGateResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Fresh zeroed PII counters. */
export function emptyRedactionCounts(): Record<PiiKind, number> {
  return {
    email: 0,
    phone: 0,
    'card-number': 0,
    'ssn-like': 0,
    'api-key-like': 0,
    ipv4: 0,
    'url-credential': 0
  };
}

/** Millis to samples at a rate, rounded, minimum one sample. */
export function msToSamples(ms: number, sampleRate: number): number {
  return Math.max(1, Math.round((ms * sampleRate) / 1000));
}

/** Samples to millis at a rate. */
export function samplesToMs(samples: number, sampleRate: number): number {
  return sampleRate > 0 ? (samples / sampleRate) * 1000 : 0;
}

/** Amplitude to dBFS with a -120 dB floor for finite comparisons. */
export function amplitudeToDbfs(amplitude: number): number {
  const magnitude = Math.abs(amplitude);
  if (magnitude <= 1e-12) return -120;
  return Math.max(-120, 20 * Math.log10(magnitude));
}

/** NaN-safe clamp into [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Exhaustiveness guard for discriminated unions. */
export function assertNever(value: never, message: string): never {
  throw new Error(`${message}: ${String(value)}`);
}
