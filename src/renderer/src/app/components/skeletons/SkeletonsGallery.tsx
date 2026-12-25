"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { AgentCardSkeleton } from "./AgentCardSkeleton";
import { ArtifactsViewSkeleton } from "./ArtifactsViewSkeleton";
import { CalendarSkeleton } from "./CalendarSkeleton";
import { ChatPanelSkeleton } from "./ChatPanelSkeleton";
import { ChatRailSkeleton } from "./ChatRailSkeleton";
import { ChatStreamSkeleton } from "./ChatStreamSkeleton";
import { CodeViewerSkeleton } from "./CodeViewerSkeleton";
import { CommandPaletteSkeleton } from "./CommandPaletteSkeleton";
import { ComposerSkeleton } from "./ComposerSkeleton";
import { DataTableSkeleton } from "./DataTableSkeleton";
import { FileTreeSkeleton } from "./FileTreeSkeleton";
import { InspectorRailSkeleton } from "./InspectorRailSkeleton";
import { InspectorSkeleton } from "./InspectorSkeleton";
import { KanbanSkeleton } from "./KanbanSkeleton";
import { McpsSkillsSkeleton } from "./McpsSkillsSkeleton";
import { MediaGallerySkeleton } from "./MediaGallerySkeleton";
import { MessageSkeleton } from "./MessageSkeleton";
import { SourcesViewSkeleton } from "./SourcesViewSkeleton";
import { StatCardSkeleton } from "./StatCardSkeleton";
import { SubAgentsViewSkeleton } from "./SubAgentsViewSkeleton";
import { TerminalSkeleton } from "./TerminalSkeleton";
import { ThinkingSkeleton } from "./ThinkingSkeleton";
import { TimelineSkeleton } from "./TimelineSkeleton";
import { ToolCallSkeleton } from "./ToolCallSkeleton";
import {
  AsciiBone,
  AsciiNoise,
  BreatheBars,
  CascadeList,
  DotMatrixBone,
  LivingBone,
  MorphReveal,
  OrbitBone,
  PulseRings,
  SignalLine,
  SignalWire,
  StatusSkeleton,
  StreamText,
  boneSeed,
} from "./motion";
import { ShimmerBone } from "./ShimmerBone";
import { ModulePageSkeleton } from "./ModulePageSkeleton";
import { ProfileCardSkeleton } from "./ProfileCardSkeleton";
import { GaugeClusterSkeleton } from "./GaugeClusterSkeleton";
import { EditorSkeleton } from "./EditorSkeleton";
import { FeedSkeleton } from "./FeedSkeleton";

/* ============================================================================
   SkeletonsGallery — the Motion Lab wall for the skeleton system.
   All twenty-eight composites in a labeled 1/2-col grid, with live variant
   togglers for the role-switching and tab-switching pieces — plus the
   living bone system itself: MOTION WAVE IV, the primitives (living bones,
   streams, orbits, rings, breathing telemetry, live wires, cascading lists)
   shown raw, in three waves of composites.
   ========================================================================= */

export interface SkeletonsGalleryProps {
  className?: string;
}

type MessageRole = "agent" | "user";
type InspectorTab = "files" | "terminal" | "timeline";

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex items-center gap-0.5 rounded-md border border-border bg-muted/30 p-0.5"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "text-micro cursor-pointer rounded-[5px] px-2 py-1 transition-colors duration-150",
              active
                ? "bg-primary/20 text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function GalleryCell({
  index,
  name,
  children,
  controls,
}: {
  index: number;
  name: string;
  children: ReactNode;
  controls?: ReactNode;
}) {
  return (
    <div className="panel-surface p-5">
      <div className="mb-4 flex min-h-6 items-center justify-between gap-2">
        <span className="text-micro text-muted-foreground">
          {String(index).padStart(2, "0")} · {name}
        </span>
        {controls}
      </div>
      {children}
    </div>
  );
}

const MESSAGE_ROLES: readonly SegmentedOption<MessageRole>[] = [
  { value: "agent", label: "AGENT" },
  { value: "user", label: "USER" },
];

const INSPECTOR_TABS: readonly SegmentedOption<InspectorTab>[] = [
  { value: "files", label: "FILES" },
  { value: "terminal", label: "TERMINAL" },
  { value: "timeline", label: "TIMELINE" },
];

export function SkeletonsGallery({ className }: SkeletonsGalleryProps) {
  const [messageRole, setMessageRole] = useState<MessageRole>("agent");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("files");

  return (
    <section className={cn("mx-auto w-full max-w-5xl", className)}>
      {/* gallery header */}
      <header className="mb-5">
        <p className="text-micro text-primary/80">◇ SELFIMPULSE / SKELETON SYSTEM</p>
        <h2 className="mt-1.5 text-lg font-semibold tracking-tight">
          Loading States · 41 Composites, four waves
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Every ghost mirrors the real component it stands in for — same bone
          rhythm, same molten warmth, pure CSS motion, every bone on its own
          detuned clock.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GalleryCell
          index={1}
          name="MESSAGE"
          controls={
            <SegmentedControl
              label="Message variant"
              value={messageRole}
              options={MESSAGE_ROLES}
              onChange={setMessageRole}
            />
          }
        >
          <MessageSkeleton role={messageRole} />
        </GalleryCell>

        <GalleryCell index={2} name="TOOL CALL">
          <ToolCallSkeleton />
        </GalleryCell>

        <GalleryCell index={3} name="THINKING">
          <ThinkingSkeleton />
        </GalleryCell>

        <GalleryCell index={4} name="FILE TREE">
          <FileTreeSkeleton />
        </GalleryCell>

        <GalleryCell index={5} name="CODE VIEWER">
          <CodeViewerSkeleton />
        </GalleryCell>

        <GalleryCell index={6} name="TERMINAL">
          <TerminalSkeleton />
        </GalleryCell>

        <GalleryCell index={7} name="TIMELINE">
          <TimelineSkeleton />
        </GalleryCell>

        <GalleryCell index={8} name="AGENT CARD">
          <AgentCardSkeleton />
        </GalleryCell>

        <GalleryCell index={9} name="STAT CARD">
          <StatCardSkeleton />
        </GalleryCell>

        <GalleryCell index={10} name="COMMAND PALETTE">
          <CommandPaletteSkeleton />
        </GalleryCell>

        <GalleryCell index={11} name="COMPOSER">
          <ComposerSkeleton />
        </GalleryCell>

        <GalleryCell index={12} name="CHAT PANEL">
          <ChatPanelSkeleton />
        </GalleryCell>

        <GalleryCell
          index={13}
          name="INSPECTOR"
          controls={
            <SegmentedControl
              label="Inspector variant"
              value={inspectorTab}
              options={INSPECTOR_TABS}
              onChange={setInspectorTab}
            />
          }
        >
          <InspectorSkeleton tab={inspectorTab} />
        </GalleryCell>

        <GalleryCell index={14} name="CHAT RAIL">
          <ChatRailSkeleton />
        </GalleryCell>

        <GalleryCell index={15} name="INSPECTOR RAIL">
          <InspectorRailSkeleton />
        </GalleryCell>

        <GalleryCell index={16} name="SUB-AGENTS VIEW">
          <SubAgentsViewSkeleton />
        </GalleryCell>

        <GalleryCell index={17} name="SOURCES VIEW">
          <SourcesViewSkeleton />
        </GalleryCell>

        <GalleryCell index={18} name="MCPS & SKILLS">
          <McpsSkillsSkeleton />
        </GalleryCell>

        <GalleryCell index={19} name="ARTIFACTS VIEW">
          <ArtifactsViewSkeleton />
        </GalleryCell>
      </div>

      {/* ——— the living bone system — motion wave IV ——— */}
      <header className="mb-5 mt-10">
        <p className="text-micro text-primary/80">◇ SELFIMPULSE / LIVING BONE SYSTEM</p>
        <h2 className="mt-1.5 text-lg font-semibold tracking-tight">
          The living bone system · Motion Wave IV
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The primitives behind the ghosts, shown raw: hero bones glowing from
          within, lines still being typed, satellites orbiting round bones,
          rings breathing outward, live telemetry, wires with traffic on them
          and lists that take the wind together.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GalleryCell index={20} name="LIVING BONE">
          <LivingBone
            seed={boneSeed("gallery", "living", 0)}
            className="h-10 w-44 rounded-[4px]"
          />
        </GalleryCell>

        <GalleryCell index={21} name="STREAM TEXT">
          <StreamText
            seed={boneSeed("gallery", "stream", 0)}
            className="h-3 w-3/4 rounded-[2px]"
          />
        </GalleryCell>

        <GalleryCell index={22} name="PULSE RINGS">
          <PulseRings
            seed={boneSeed("gallery", "rings", 0)}
            className="size-12"
          />
        </GalleryCell>

        <GalleryCell index={23} name="ORBIT BONE">
          <OrbitBone
            seed={boneSeed("gallery", "orbit", 0)}
            className="size-11"
          />
        </GalleryCell>

        <GalleryCell index={24} name="BREATHE BARS">
          <BreatheBars
            seed={boneSeed("gallery", "bars", 0)}
            heights={[10, 18, 7, 22, 14, 19, 11, 24, 16]}
            barWidth="6px"
            gap="6px"
          />
        </GalleryCell>

        <GalleryCell index={25} name="SIGNAL LINE">
          <SignalLine
            seed={boneSeed("gallery", "signal", 0)}
            className="h-2 w-4/5 rounded-[2px]"
          />
        </GalleryCell>

        <GalleryCell index={26} name="SIGNAL WIRE">
          <SignalWire
            seed={boneSeed("gallery", "wire", 0)}
            lines={4}
          />
        </GalleryCell>

        <GalleryCell index={27} name="CASCADE LIST">
          <CascadeList
            seed={boneSeed("gallery", "cascade", 0)}
            rows={4}
          />
        </GalleryCell>
      </div>

      {/* ——— the second wave — five more composites ——— */}
      <header className="mb-5 mt-10">
        <p className="text-micro text-primary/80">◇ SELFIMPULSE / SECOND WAVE</p>
        <h2 className="mt-1.5 text-lg font-semibold tracking-tight">
          The second wave · five more composites
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Five composites born living — a data grid whose rows take the wind,
          a board where cards fall in cascades, a month of breathing cells, a
          gallery wall that develops like a photograph, and a conversation
          mid-stream.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GalleryCell index={28} name="DATA TABLE">
          <DataTableSkeleton />
        </GalleryCell>

        <GalleryCell index={29} name="KANBAN">
          <KanbanSkeleton />
        </GalleryCell>

        <GalleryCell index={30} name="CALENDAR">
          <CalendarSkeleton />
        </GalleryCell>

        <GalleryCell index={31} name="MEDIA GALLERY">
          <MediaGallerySkeleton />
        </GalleryCell>

        <GalleryCell index={32} name="CHAT STREAM">
          <ChatStreamSkeleton />
        </GalleryCell>
      </div>

      {/* ——— the third wave — four more composites, born living ——— */}
      <header className="mb-5 mt-10">
        <p className="text-micro text-primary/80">◇ SELFIMPULSE / THIRD WAVE</p>
        <h2 className="mt-1.5 text-lg font-semibold tracking-tight">
          The third wave · four more composites
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The system keeps growing: a member profile mid-arrival, an instrument
          panel with needles of light that never agree on a beat, a document
          still being composed, and a feed that is not loading — it is
          arriving, card by card, each on its own clock.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GalleryCell index={33} name="PROFILE CARD">
          <ProfileCardSkeleton />
        </GalleryCell>

        <GalleryCell index={34} name="GAUGE CLUSTER">
          <GaugeClusterSkeleton />
        </GalleryCell>

        <GalleryCell index={35} name="EDITOR">
          <EditorSkeleton />
        </GalleryCell>

        <GalleryCell index={36} name="FEED">
          <FeedSkeleton />
        </GalleryCell>
      </div>

      {/* ——— the fourth wave — the 2026-2027 additions ——— */}
      <header className="mb-5 mt-10">
        <p className="text-micro text-primary/80">◇ SELFIMPULSE / FOURTH WAVE</p>
        <h2 className="mt-1.5 text-lg font-semibold tracking-tight">
          The fourth wave · the 2026-2027 additions
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Four dialects from the 2026-2027 research: a wordmark whose
          characters flicker through ghosts on their way to themselves,
          corner brackets that twinkle like a reticle finding focus, a
          skeleton that SPEAKS — its status rotating while the bones
          breathe — and the morph hand-off, where a skeleton dissolves
          into the content instead of swapping with it.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GalleryCell index={37} name="ASCII BONE">
          <div className="flex flex-col gap-3">
            <AsciiBone seed={boneSeed("gallery", "ascii", 0)} text="SELFIMPULSE" />
            <AsciiNoise
              seed={boneSeed("gallery", "ascii-noise", 0)}
              columns={24}
              rows={3}
            />
          </div>
        </GalleryCell>

        <GalleryCell index={38} name="DOT-MATRIX BRACKET">
          <DotMatrixBone
            seed={boneSeed("gallery", "dmx", 0)}
            className="flex h-24 items-center justify-center"
          >
            <span className="text-micro text-muted-foreground">
              the reticle finds focus
            </span>
          </DotMatrixBone>
        </GalleryCell>

        <GalleryCell index={39} name="STATUS SKELETON">
          <StatusSkeleton seed={boneSeed("gallery", "status", 0)} lines={2} />
        </GalleryCell>

        <GalleryCell index={40} name="MORPH REVEAL">
          <MorphDemo />
        </GalleryCell>
      </div>

      {/* ——— the page primitive — the generic module page, reserved in bones ——— */}
      <header className="mb-5 mt-10">
        <p className="text-micro text-primary/80">◇ SELFIMPULSE / PAGE PRIMITIVE</p>
        <h2 className="mt-1.5 text-lg font-semibold tracking-tight">
          The module page · header, rows and side panel
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          One generic page shape every module can dwell on: a header bar, a list
          column and a detail rail, every placeholder holding its real box so
          the module swapping in never shifts the page.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4">
        <GalleryCell index={41} name="MODULE PAGE">
          <div className="h-80 overflow-hidden rounded-lg border border-border">
            <ModulePageSkeleton label="Loading module" rows={5} />
          </div>
        </GalleryCell>
      </div>
    </section>
  );
}

/* ——— the morph demo — a hand-off you can replay. Press ARRIVE: the bone
    stack dissolves upward while the message rises beneath it — the same
    gesture every module switch now performs in the outlet. Each replay
    re-mounts the reveal (keyed by a run counter) so the skeleton layer
    returns with fresh clocks. ——— */
function MorphDemo() {
  const [arrived, setArrived] = useState(false);
  const [run, setRun] = useState(0);

  return (
    <div className="flex flex-col gap-3">
      <div className="relative h-16 overflow-hidden rounded-lg border border-border/60">
        <MorphReveal
          key={run}
          morphed={arrived}
          skeleton={
            <div className="flex h-full flex-col justify-center gap-2 px-4">
              <ShimmerBone className="h-2.5 w-1/2" rounded="sm" variant="tide" />
              <ShimmerBone className="h-2.5 w-3/4" rounded="sm" variant="wave" />
            </div>
          }
        >
          <div className="flex h-full flex-col justify-center px-4">
            <p className="text-[length:var(--t-13)] font-medium text-foreground">
              The content arrived.
            </p>
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              The skeleton dissolved into it — no swap, a becoming.
            </p>
          </div>
        </MorphReveal>
      </div>
      <button
        type="button"
        onClick={() => {
          setArrived(false);
          setRun((r) => r + 1);
          /* a beat of skeleton, then the morph plays again */
          window.setTimeout(() => setArrived(true), 420);
        }}
        className="w-fit rounded-md border border-border px-2.5 py-1 text-micro text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground active:scale-[0.97]"
      >
        {arrived ? "REPLAY MORPH" : "ARRIVE"}
      </button>
    </div>
  );
}
