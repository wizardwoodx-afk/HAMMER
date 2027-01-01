"use client";

/* ============================================================================
   SELFIMPULSE — Skeletons module barrel
   Craft-first loading states. One primitive (ShimmerBone), a living motion
   layer (./motion), and twenty-four composites that mirror the real
   components they stand in for.
   ========================================================================= */

export { ShimmerBone, type ShimmerBoneProps, type ShimmerBoneVariant, boneIdentity } from "./ShimmerBone";
export {
  MODULE_PAGE_ROW_MAX,
  MODULE_PAGE_ROW_MIN,
  ModulePageSkeleton,
  type ModulePageSkeletonProps,
} from "./ModulePageSkeleton";

/* ——— placeholder lifecycle: delayed appearance, then a reduced-motion-aware reveal ——— */

/* ——— the living motion layer (wave IV) — detuned clocks, organic stagger ——— */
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
} from "./motion/jitter";
export { BoneMotionProvider, useBoneMotion } from "./motion/motion-context";
export { LivingBone, type LivingBoneProps } from "./motion/living-bone";
export { StreamText, type StreamTextProps } from "./motion/stream-text";
export { PulseRings, type PulseRingsProps } from "./motion/pulse-rings";
export { OrbitBone, type OrbitBoneProps } from "./motion/orbit-bone";
export { BreatheBars, type BreatheBarsProps } from "./motion/breathe-bars";
export {
  SignalLine,
  SignalWire,
  type SignalLineProps,
  type SignalWireProps,
} from "./motion/signal-line";
export { CascadeList, type CascadeListProps } from "./motion/cascade-list";

/* ——— the composites ——— */
export { MessageSkeleton, type MessageSkeletonProps } from "./MessageSkeleton";
export { ToolCallSkeleton, type ToolCallSkeletonProps } from "./ToolCallSkeleton";
export { ThinkingSkeleton, type ThinkingSkeletonProps } from "./ThinkingSkeleton";
export { FileTreeSkeleton, type FileTreeSkeletonProps } from "./FileTreeSkeleton";
export { CodeViewerSkeleton, type CodeViewerSkeletonProps } from "./CodeViewerSkeleton";
export { TerminalSkeleton, type TerminalSkeletonProps } from "./TerminalSkeleton";
export { TimelineSkeleton, type TimelineSkeletonProps } from "./TimelineSkeleton";
export { AgentCardSkeleton, type AgentCardSkeletonProps } from "./AgentCardSkeleton";
export { StatCardSkeleton, type StatCardSkeletonProps } from "./StatCardSkeleton";
export {
  CommandPaletteSkeleton,
  type CommandPaletteSkeletonProps,
} from "./CommandPaletteSkeleton";
export { ComposerSkeleton, type ComposerSkeletonProps } from "./ComposerSkeleton";
export { ChatPanelSkeleton, type ChatPanelSkeletonProps } from "./ChatPanelSkeleton";
export { InspectorSkeleton, type InspectorSkeletonProps } from "./InspectorSkeleton";
export { ChatRailSkeleton, type ChatRailSkeletonProps } from "./ChatRailSkeleton";
export { InspectorRailSkeleton, type InspectorRailSkeletonProps } from "./InspectorRailSkeleton";
export { SubAgentsViewSkeleton, type SubAgentsViewSkeletonProps } from "./SubAgentsViewSkeleton";
export { SourcesViewSkeleton, type SourcesViewSkeletonProps } from "./SourcesViewSkeleton";
export { McpsSkillsSkeleton, type McpsSkillsSkeletonProps } from "./McpsSkillsSkeleton";
export { ArtifactsViewSkeleton, type ArtifactsViewSkeletonProps } from "./ArtifactsViewSkeleton";

/* ——— the new shapes (wave IV) — table · board · month · wall · stream ——— */
export { DataTableSkeleton, type DataTableSkeletonProps } from "./DataTableSkeleton";
export { KanbanSkeleton, type KanbanSkeletonProps } from "./KanbanSkeleton";
export { CalendarSkeleton, type CalendarSkeletonProps } from "./CalendarSkeleton";
export { MediaGallerySkeleton, type MediaGallerySkeletonProps } from "./MediaGallerySkeleton";
export { ChatStreamSkeleton, type ChatStreamSkeletonProps } from "./ChatStreamSkeleton";

/* ——— the new shapes (wave IV, second tranche) — profile · gauges · editor · feed ——— */
export { ProfileCardSkeleton, type ProfileCardSkeletonProps } from "./ProfileCardSkeleton";
export { GaugeClusterSkeleton, type GaugeClusterSkeletonProps } from "./GaugeClusterSkeleton";
export { EditorSkeleton, type EditorSkeletonProps } from "./EditorSkeleton";
export { FeedSkeleton, type FeedSkeletonProps } from "./FeedSkeleton";

export { SkeletonsGallery } from "./SkeletonsGallery";

/* The per-module mirror skeletons that used to back the shell outlet's boot
   stage are retired from loading paths (the outlet waits under the quiet
   labelled loader instead). The files live in
   D:\selfimpulse\archive\skeletons-module-2026-12-23\module\ per the
   non-destructive policy; nothing is exported from here anymore. */
export { PageSkeleton, type PageSkeletonKind, type PageSkeletonProps } from "./PageSkeleton";
