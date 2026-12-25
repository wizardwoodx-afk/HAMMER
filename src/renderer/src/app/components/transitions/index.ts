"use client";

/* ============================================================================
   SELFIMPULSE — TRANSITIONS
   Craft-level motion primitives for the Agent Foundry.
   Barrel: one export surface for the module + the EASING LAW tokens.
   ========================================================================= */

export * from "./transition-tokens";

export { BlurReveal, type BlurRevealProps } from "./blur-reveal";
export { StaggerGroup, StaggerItem, type StaggerGroupProps, type StaggerItemProps } from "./stagger";
export { PanelCollapse, type PanelCollapseProps } from "./panel-collapse";
export { MorphPill, type MorphPillProps } from "./morph-pill";
export { ScaleFadeIn, type ScaleFadeInProps } from "./scale-fade-in";
export { SlideIn, type SlideInProps, type SlideDirection } from "./slide-in";
export { CrossfadeSwap, type CrossfadeSwapProps } from "./crossfade-swap";
export { ExpandableCard, type ExpandableCardProps, type ExpandableAccent } from "./expandable-card";
export { MessageEntrance, type MessageEntranceProps } from "./message-entrance";
export { StatusMorph, type StatusMorphProps, type TStatus } from "./status-morph";
export { DrawerSlide, type DrawerSlideProps, type DrawerSide } from "./drawer-slide";
export { GlowingDivider, type GlowingDividerProps } from "./glowing-divider";
export { PageReveal, type PageRevealProps } from "./page-reveal";
export { TabTransition, type TabTransitionProps } from "./tab-transition";
export { GlassMorph, type GlassMorphProps } from "./glass-morph";
export { CurtainReveal, type CurtainRevealProps } from "./curtain-reveal";
export { SharedAxisX, type SharedAxisXProps } from "./shared-axis-x";
export { ElasticScaleIn, type ElasticScaleInProps } from "./elastic-scale-in";
export { StaggerCascade, CascadeItem, type StaggerCascadeProps, type CascadeItemProps } from "./stagger-cascade";
export { TextFadeSwap, textSwapClasses, TEXT_SWAP_MS, type TextFadeSwapProps } from "./text-fade-swap";

export { TransitionsGallery } from "./TransitionsGallery";
