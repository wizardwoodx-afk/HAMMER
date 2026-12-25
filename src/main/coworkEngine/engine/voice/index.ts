/**
 * Voice module barrel.
 *
 * Pure, local-first speech front-end: numeric frames in, structured feature
 * and decision descriptors out. No audio device, file, or network access.
 * Public surface is grouped by stage with explicit named exports.
 */

// -- contracts -----------------------------------------------------------------
export type {
  Millis,
  PcmEncoding,
  AudioSpec,
  MonoPcm,
  LevelStats,
  VadState,
  VadFrameResult,
  VadEventKind,
  VadEvent,
  UtteranceSegment,
  OfflineSegment,
  BargeInEvent,
  WakeTemplate,
  WakeHit,
  AsrSegment,
  AsrResult,
  AsrRequest,
  AsrFeatureSet,
  SegmentAudioStats,
  Prosody,
  EmphasisLevel,
  ProsodySpan,
  SpeakChunk,
  SynthesisEventKind,
  SynthesisEvent,
  SynthesizedAudioDescriptor,
  LexiconEntry,
  SlotKind,
  SlotValue,
  CommandSlotSpec,
  CommandIntent,
  CommandMatch,
  MatchExplanation,
  GrammarMatchResult,
  CommandIntentDraft,
  ConfirmationDecision,
  SessionState,
  SessionTransitionReason,
  SessionTransition,
  SessionSnapshot,
  PiiKind,
  RedactionCounts,
  RedactionReport,
  DatedRecord,
  RetentionSweepReport,
  VoicePrivacyPolicy,
  CaptureGateResult
} from './types';
export {
  PCM_SAMPLE_BYTES,
  NEUTRAL_PROSODY,
  EMPHASIS_LEVELS,
  SLOT_KIND_VALUES,
  emptyRedactionCounts,
  msToSamples,
  samplesToMs,
  amplitudeToDbfs,
  clamp,
  assertNever
} from './types';

// -- configuration ---------------------------------------------------------------
export type {
  VadConfig,
  SegmenterConfig,
  WakeConfig,
  SessionPolicyConfig,
  GrammarConfig,
  PrivacyConfig,
  TtsConfig,
  VoiceConfig
} from './config';
export {
  DEFAULT_VOICE_FRAME,
  DEFAULT_VOICE_CONFIG,
  VOICE_FRAME_SAMPLES,
  resolveVoiceConfig
} from './config';

// -- DSP: transforms and buffers --------------------------------------------------
export { ComplexFft, RealFft, nextPowerOfTwo, binMagnitudeDb, binFrequency, normalizeSpectrum } from './dsp/fft';
export type { WindowName } from './dsp/windows';
export {
  WINDOW_NAMES,
  hannWindow,
  hammingWindow,
  blackmanWindow,
  blackmanHarrisWindow,
  bartlettWindow,
  kaiserWindow,
  makeWindow,
  frameSignal,
  overlapAdd,
  windowCoherentGain,
  windowEnbw,
  powerSpectrumNormalization
} from './dsp/windows';
export {
  s16FromFloat,
  floatFromS16,
  clampFloat,
  decodePcm,
  encodeMonoPcm,
  downmixToMono,
  decodeToMono,
  LinearResampler,
  SincResampler,
  makeResampler,
  measureLevels,
  DcRemover,
  normalizePeak,
  softGate,
  PcmRingBuffer,
  concatPcm,
  durationMs,
  framePcm
} from './dsp/pcm';

// -- DSP: features and detectors ---------------------------------------------------
export { hzToMel, melToHz, MelFilterbank, DctMatrix, MelFrontend, cmvnNormalize, deltaFeatures, concatFeatures, featureDistance, cosineSimilarity } from './dsp/mel';
export { percentile, estimateSnrDb, voicedRatio, SpectralAnalyzer, analyzeSegment } from './dsp/features';
export { NoiseFloorTracker, VoiceActivityDetector } from './dsp/vad';
export type { DtwResult, WakeSpotterDeps, EnrollOutcome } from './dsp/wake';
export { constrainedDtw, dtwScoreFromAvgCost, WakeSpotter } from './dsp/wake';
export type { SegmenterDeps } from './dsp/segments';
export { UtteranceSegmenter, segmentOffline, segmentDurationMs } from './dsp/segments';

// -- ASR: feature frames and text normalization ------------------------------------
export type { FeatureExtractorOptions } from './asr/features';
export { AsrFeatureExtractor } from './asr/features';
export {
  DEFAULT_FILLERS,
  removeFillers,
  parseSpokenNumber,
  convertNumbers,
  convertOrdinals,
  convertTimes,
  convertDurations,
  applySentenceCasings,
  DEFAULT_POST_PROCESSOR_CONFIG,
  TranscriptPostProcessor
} from './asr/itn';
export type { PostProcessorConfig } from './asr/itn';

// -- grammar ----------------------------------------------------------------------
export { GRAMMAR_ERROR_CODES, tokenize, editDistanceWithin, isSlotToken, patternTokenKind, validateIntentDraft, classifyConfirmation, CommandGrammar, defaultIntentDrafts } from './grammar';
export type { CommandGrammarDeps, GrammarStats } from './grammar';

// -- TTS -------------------------------------------------------------------------
export type { MarkupWarning, ParseOutcome } from './tts/ssml';
export { parseRate, parsePitchSemitones, parseVolumeDb, parseBreakMs, parseEmphasisLevel, parseMarkup, mergeSpans, totalBreakMs } from './tts/ssml';
export type { ChunkerConfig } from './tts/chunker';
export { splitSentences, hardSplit, estimateChunkMs, chunkSpans, totalEstimatedMs, chunkPlainText, DEFAULT_CHUNKER_CONFIG } from './tts/chunker';
export type { VoiceProfile } from './tts/voices';
export { BUILTIN_VOICE_PROFILES, VoiceProfileRegistry, BUILTIN_LEXICON, PronunciationLexicon, speakableVersions } from './tts/voices';
export type { DescriptorOptions } from './tts/renderer';
export { buildSynthesisDescriptor, OfflineTtsRenderer, TtsRendererRegistry } from './tts/renderer';

// -- session and privacy ----------------------------------------------------------
export { ALLOWED_TRANSITIONS, VoiceSessionMachine } from './session';
export type { VoiceSessionDeps, StartResult } from './session';
export { resolvePrivacyPolicy, ensureCaptureAllowed, redactTranscript, PrivacyGuard, validateRetentionMs, validateMaxArtifactBytes } from './privacy';
