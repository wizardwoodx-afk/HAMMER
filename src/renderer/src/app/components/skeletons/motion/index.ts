"use client";

/* ============================================================================
   SELFIMPULSE — Living motion primitives barrel (motion wave IV)
   ----------------------------------------------------------------------------
   The vocabulary of a skeleton that is alive. Every primitive here is built
   on the same two laws:
     1. pure CSS motion — no JS loops, no timers, no re-renders
     2. detuned clocks — every instance carries a deterministic organic
        period (see ./jitter.ts), so nothing marches in lockstep
   Compose them into module skeletons the way prose composes words.
   ========================================================================= */

export {
  boneHash,
  detune,
  organic,
  pickVariant,
  jitterStyle,
  boneSeed,
  type DetuneOptions,
  type OrganicOptions,
  type JitterStyleOptions,
  type JitterStyle,
} from "./jitter";

export { BoneMotionProvider, useBoneMotion } from "./motion-context";

export { LivingBone, type LivingBoneProps } from "./living-bone";
export { StreamText, type StreamTextProps } from "./stream-text";
export { PulseRings, type PulseRingsProps } from "./pulse-rings";
export { OrbitBone, type OrbitBoneProps } from "./orbit-bone";
export { BreatheBars, type BreatheBarsProps } from "./breathe-bars";
export {
  SignalLine,
  SignalWire,
  type SignalLineProps,
  type SignalWireProps,
} from "./signal-line";
export { CascadeList, type CascadeListProps } from "./cascade-list";

/* ——— motion wave V — the 2026-2027 additions ——— */
export {
  AsciiBone,
  AsciiNoise,
  type AsciiBoneProps,
  type AsciiNoiseProps,
} from "./ascii-bone";
export {
  DotMatrixBone,
  type DotMatrixBoneProps,
} from "./dot-matrix-bone";
export {
  StatusSkeleton,
  DEFAULT_STATUS_PHRASES,
  type StatusSkeletonProps,
} from "./status-skeleton";
export { MorphReveal, type MorphRevealProps } from "./morph-reveal";
