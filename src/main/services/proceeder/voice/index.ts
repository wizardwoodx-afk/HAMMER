export * from './speechProviders'
export * from './voiceSession'
export * from './bargeIn'
// Explicit: osSpeech also declares a SpeechSynthesisLike shape, and the
// speechProviders one is the canonical export.
export {
  createOsSpeechSynthesis,
  osSpeechCommandsFor,
  DEFAULT_OS_SPEECH_TIMEOUT_MS,
  type OsSpeechCommand,
  type OsSpeechOptions,
  type OsSpeechSynthesis,
  type SpeechChildProcess,
  type SpeechSpawn
} from './osSpeech'
