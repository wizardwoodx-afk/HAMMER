/**
 * SELFIMPULSE — Agent Foundry · Loaders module
 * ----------------------------------------------------------------------------
 * 33 loopable loading states sharing one API (`LoaderProps`): a fixed-size
 * stage, three paces, three tones, optional `.text-micro` caption, and
 * reduced-motion fallbacks. `LoadersGallery` is the Motion Lab specimen
 * shelf that renders them all live; `TextShimmer` is the text effect the
 * working-word loaders draw with.
 *
 * The main loading vocabulary is the radar spinner family: `RadarSpinner`
 * (one element, baked frames) behind OsLoader/InlineActivity, `RingLoader`
 * for non-agent work on the shared spin phase, and the text effects
 * `TextShimmer`, `TextReveal` and `RollingNumber`. Their motion primitives
 * live in `@/motion`.
 */

/* the in-service set — see os-loader.tsx. These are the only loaders the
   product mounts; the rest of this barrel is the Motion Lab specimen shelf. */
export {
  OsLoader,
  QuietLoader,
  InlineActivity,
  ApertureLoader,
  type OsLoaderProps,
  type QuietLoaderProps,
  type InlineActivityProps,
} from "./os-loader";
export { InlineShimmer, type InlineShimmerProps } from "./inline-shimmer";
export {
  normalizeProgress,
  ProgressLoader,
  type ProgressLoaderProps,
} from "./progress-loader";
export {
  LOADER_DELAY_MS,
  LOADER_MIN_VISIBLE_MS,
  useDelayedLoading,
  type DelayedLoadingOptions,
} from "./use-delayed-loading";

export { BeadLoader, type BeadLoaderProps } from "./bead-loader";
export { RadarSpinner, type RadarSpinnerProps } from "./radar-spinner";
export { RingLoader, type RingLoaderProps } from "./ring-loader";
export { RollingNumber, rollDirection, rollingText, type RollingNumberProps } from "./rolling-number";
export { TextReveal, type TextRevealProps } from "./text-reveal";
export {
  createTextRevealState,
  selectTextRevealEntering,
  selectTextRevealLeaving,
  selectTextRevealReady,
  selectTextRevealSwapping,
  selectTextRevealTrackWidth,
  TEXT_REVEAL_READY_TIMEOUT_MS,
  transitionTextReveal,
  type TextRevealEffect,
  type TextRevealEvent,
  type TextRevealState,
  type TextRevealTransition,
} from "./text-reveal-machine";
export {
  createTextShimmerState,
  DISPOSED_TEXT_SHIMMER_EVENT,
  DISPOSED_TEXT_SHIMMER_STATE,
  INITIAL_ACTIVE_TEXT_SHIMMER_STATE,
  INITIAL_INACTIVE_TEXT_SHIMMER_STATE,
  selectTextShimmerActive,
  selectTextShimmerRunning,
  syncTextShimmerEvent,
  TEXT_SHIMMER_SWAP_MS,
  transitionTextShimmer,
  type TextShimmerEvent,
  type TextShimmerState,
} from "./text-shimmer-machine";
export { TextShimmer, splitChars, type TextShimmerProps } from "./text-shimmer";
export {
  flushPending,
  observeSpinPhase,
  pinSpinPhase,
  resetSpinPhase,
  schedulePin,
  useSpinPhase,
} from "./spin-phase";
export { OneCellLoader, type OneCellLoaderProps } from "./one-cell-loader";
export {
  ONE_CELL_SEQUENCES,
  ONE_CELL_SEQUENCE_IDS,
  effectiveElapsed,
  oneCellFrameAt,
  restingFrame,
  type OneCellFrame,
  type OneCellFrameAt,
  type OneCellSequence,
  type OneCellSequenceId,
} from "./one-cell-motion";
export {
  clampFps,
  resetSharedClock,
  sharedClockSubscribers,
  subscribeSharedClock,
  useSharedClock,
  type ClockListener,
} from "./shared-clock";
export {
  SiGeoLoader,
  type SiGeoLoaderProps,
} from "./impulse-geo-loader";
export { FadeGlowText } from "./fade-glow-text";
export { AgentPulseLoader } from "./agent-pulse-loader";
export { BeamLoader } from "./beam-loader";
export { CircuitLoader } from "./circuit-loader";
export { CompileLoader } from "./compile-loader";
export { CompassLoader } from "./compass-loader";
export { CountdownRingLoader } from "./countdown-ring-loader";
export { GearLoader } from "./gear-loader";
export { GlassRingLoader } from "./glass-ring-loader";
export { GridPulseLoader } from "./grid-pulse-loader";
export { HelixLoader } from "./helix-loader";
export { HelixStrandLoader } from "./helix-strand-loader";
export { HexSpinnerLoader } from "./hex-spinner-loader";
export { InfinityLoader } from "./infinity-loader";
export { LoadersGallery, LOADER_COUNT } from "./LoadersGallery";
export { LiquidOrbLoader } from "./liquid-orb-loader";
export { LogStreamLoader } from "./log-stream-loader";
export { MorphBlobLoader } from "./morph-blob-loader";
export { MorphOrbLoader } from "./morph-orb-loader";
export { NeuralLoader } from "./neural-loader";
export { OrbitalLoader } from "./orbital-loader";
export { PendulumLoader } from "./pendulum-loader";
export { PixelSortLoader } from "./pixel-sort-loader";
export { PrismBarLoader } from "./prism-bar-loader";
export { QuantumDotsLoader } from "./quantum-dots-loader";
export { RadarLoader } from "./radar-loader";
export { RadarPingLoader } from "./radar-ping-loader";
export { RippleLoader } from "./ripple-loader";
export { ScanLineLoader } from "./scan-line-loader";
export { SignalBarsLoader } from "./signal-bars-loader";
export { StackFlowLoader } from "./stack-flow-loader";
export { StreamLoader } from "./stream-loader";
export { TypewriterLoader, type TypewriterLoaderProps } from "./typewriter-loader";
export { WaveformLoader } from "./waveform-loader";

export type { LoaderProps, LoaderSpeed, LoaderTone } from "./_primitives";
export { SPEED, TONE_CLASSES } from "./_primitives";
