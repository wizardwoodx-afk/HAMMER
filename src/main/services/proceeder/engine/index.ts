/**
 * Proceeder engine barrel — pure core loop with injected ports.
 * Importing this module touches no filesystem/Electron (FileJournalSink
 * loads node:fs lazily inside its methods).
 */
export {
  FrameDiffer,
  FRAME_HASH_BLOCK_BYTES,
  FRAME_HASH_SAMPLE_EVERY_BLOCKS,
  type FrameConsiderResult,
  type FrameDifferConfig,
} from './frameDiffer'

export {
  CommandParser,
  parseCommandLine,
  MAX_COORD,
  MAX_CLICK_COUNT,
  MAX_SCROLL,
  type ParsedCommandLine,
} from './commandParser'

export {
  SafetyGate,
  classifyCommand,
  type SafetyClassification,
} from './safetyGate'

export {
  ProceedJournal,
  FileJournalSink,
  MemoryJournalSink,
  redactSecrets,
  computeJournalHash,
  JOURNAL_GENESIS_HASH,
  type JournalEntry,
  type JournalEntryInput,
  type JournalSink,
  type ProceedJournalOptions,
} from './journal'

export {
  ProceederEngine,
  DEFAULT_MAX_STEPS,
  DEFAULT_MAX_FRAMES,
  DEFAULT_CONFIRM_COUNTDOWN_SECONDS,
  type ProceederEngineOptions,
  type ProceederEnginePorts,
} from './proceederEngine'

export {
  ConfirmRoundTripConfirmer,
  confirmRiskFor,
  CONFIRM_COUNTDOWN_MAX_SECONDS,
  type ConfirmResolutionReason,
  type ConfirmRisk,
  type ConfirmRoundTripOptions,
  type ConfirmRoundTripRequest,
  type ConfirmRoundTripResolution,
} from './confirmRoundTrip'
