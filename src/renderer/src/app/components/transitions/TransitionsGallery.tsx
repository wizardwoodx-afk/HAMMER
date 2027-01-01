"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { LayoutGroup } from "framer-motion";
import { Wrench } from '@/components/ui/icons';
import { cn } from "@/lib/utils";

import { BlurReveal } from "./blur-reveal";
import { StaggerGroup, StaggerItem } from "./stagger";
import { PanelCollapse } from "./panel-collapse";
import { MorphPill } from "./morph-pill";
import { ScaleFadeIn } from "./scale-fade-in";
import { SlideIn } from "./slide-in";
import type { SlideDirection } from "./slide-in";
import { CrossfadeSwap } from "./crossfade-swap";
import { ExpandableCard } from "./expandable-card";
import { MessageEntrance } from "./message-entrance";
import { StatusMorph } from "./status-morph";
import type { TStatus } from "./status-morph";
import { DrawerSlide } from "./drawer-slide";
import type { DrawerSide } from "./drawer-slide";
import { GlowingDivider } from "./glowing-divider";
import { PageReveal } from "./page-reveal";
import { TabTransition } from "./tab-transition";
import { GlassMorph } from "./glass-morph";
import { CurtainReveal } from "./curtain-reveal";
import { SharedAxisX } from "./shared-axis-x";
import { ElasticScaleIn } from "./elastic-scale-in";
import { StaggerCascade, CascadeItem } from "./stagger-cascade";
import { TextFadeSwap } from "./text-fade-swap";

/* ============================================================================
   TransitionsGallery — Motion Lab showcase.
   Every primitive in a panel cell with its micro name and a replay affordance
   that retriggers the entrance by remounting (key bump). Stateful primitives
   (PanelCollapse, ExpandableCard, StatusMorph, DrawerSlide, TabTransition)
   ship their real controls inside the cell.
   ========================================================================= */

const DEMO_BUTTON =
  "rounded-md border border-border px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent";

function useReplay(): readonly [number, () => void] {
  const [runKey, setRunKey] = useState(0);
  return [runKey, () => setRunKey((k) => k + 1)] as const;
}

function Cell({
  index,
  name,
  onReplay,
  children,
}: {
  index: number;
  name: string;
  onReplay: () => void;
  children: ReactNode;
}) {
  return (
    <div className="panel-surface flex flex-col p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <span className="text-micro text-muted-foreground">
          {String(index).padStart(2, "0")} · {name}
        </span>
        <button type="button" onClick={onReplay} className={DEMO_BUTTON}>
          Replay
        </button>
      </div>
      <div className="flex min-h-24 flex-1 items-start">{children}</div>
    </div>
  );
}

/* — 01 · BlurReveal — the signature text entrance ——————— */
function BlurRevealCell() {
  const [run, replay] = useReplay();
  return (
    <Cell index={1} name="BlurReveal" onReplay={replay}>
      <BlurReveal key={run} className="w-full">
        <p className="text-micro-lg text-primary">Session 0x2A — cooling log</p>
        <p className="mt-2 text-sm leading-relaxed text-foreground">
          The crucible preheats in three stages. Ore softens, flux settles, and the model begins to
          pour. Blur resolves as the paragraph reaches focus.
        </p>
      </BlurReveal>
    </Cell>
  );
}

/* — 02 · StaggerGroup — orchestrated chips ——————— */
function StaggerCell() {
  const [run, replay] = useReplay();
  const steps = ["heat", "pour", "temper", "quench"];
  return (
    <Cell index={2} name="StaggerGroup" onReplay={replay}>
      <StaggerGroup key={run} className="flex flex-wrap gap-2">
        {steps.map((step, i) => (
          <StaggerItem key={step} blur={2}>
            <span className="panel-inset px-2.5 py-1 text-xs text-muted-foreground">
              {String(i + 1).padStart(2, "0")} · {step}
            </span>
          </StaggerItem>
        ))}
      </StaggerGroup>
    </Cell>
  );
}

/* — 03 · PanelCollapse — animated height ——————— */
function PanelCollapseCell() {
  const [run, replay] = useReplay();
  const [open, setOpen] = useState(true);
  return (
    <Cell index={3} name="PanelCollapse" onReplay={replay}>
      <div className="flex w-full flex-col gap-2">
        <button type="button" onClick={() => setOpen((o) => !o)} className={DEMO_BUTTON}>
          {open ? "Collapse" : "Expand"}
        </button>
        <PanelCollapse key={run} open={open}>
          <div className="panel-inset p-3">
            <span className="text-micro text-primary">inspector · region</span>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              Height animates 0 ↔ auto with overflow hidden the whole way. Inspector drawers and
              accordions live here.
            </p>
          </div>
        </PanelCollapse>
      </div>
    </Cell>
  );
}

/* — 04 · MorphPill — the active-tab indicator ——————— */
function MorphPillCell() {
  const [run, replay] = useReplay();
  const tabs = ["Overview", "Agents", "Runs"];
  const [active, setActive] = useState(0);
  return (
    <Cell index={4} name="MorphPill" onReplay={replay}>
      <LayoutGroup>
        <div key={run} className="panel-inset inline-flex gap-1 p-1">
          {tabs.map((label, i) => (
            <button
              key={label}
              type="button"
              onClick={() => setActive(i)}
              className={cn(
                "relative rounded-md px-3 py-1.5 text-xs transition-colors",
                active === i ? "text-primary" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {active === i && <MorphPill layoutId="gallery-morph-pill" />}
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
      </LayoutGroup>
    </Cell>
  );
}

/* — 05 · ScaleFadeIn — pop entrance ——————— */
function ScaleFadeInCell() {
  const [run, replay] = useReplay();
  return (
    <Cell index={5} name="ScaleFadeIn" onReplay={replay}>
      <ScaleFadeIn key={run} origin="top" className="w-full">
        <div className="panel-inset w-full px-4 py-3">
          <span className="text-micro text-primary">run · 0x2A</span>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Springs to attention — scale 0.92 on a soft settle.
          </p>
        </div>
      </ScaleFadeIn>
    </Cell>
  );
}

/* — 06 · SlideIn — directional entrance with shear ——————— */
function SlideInCell() {
  const [run, replay] = useReplay();
  const dirs: SlideDirection[] = ["left", "bottom", "right", "top"];
  const from = dirs[run % dirs.length];
  return (
    <Cell index={6} name="SlideIn" onReplay={replay}>
      <SlideIn key={run} from={from} className="w-full">
        <div className="panel-inset w-full px-3 py-2.5 text-xs text-muted-foreground">
          Arrives from <span className="text-primary">{from}</span> — 24px slide, 2° shear.
        </div>
      </SlideIn>
    </Cell>
  );
}

/* — 07 · CrossfadeSwap — keyed content swap ——————— */
function CrossfadeSwapCell() {
  const [run, replay] = useReplay();
  const panes = [
    { id: "spec", label: "spec.yaml", body: "Agent spec — 3 tools, 1 model." },
    { id: "manifest", label: "manifest", body: "4 layers pinned, 128MB cached." },
    { id: "run-log", label: "run.log", body: "1.2k lines · 0 errors · 42ms p99." },
  ];
  const [i, setI] = useState(0);
  return (
    <Cell index={7} name="CrossfadeSwap" onReplay={replay}>
      <div key={run} className="flex w-full flex-col gap-2">
        <button type="button" onClick={() => setI((v) => (v + 1) % panes.length)} className={DEMO_BUTTON}>
          Next pane
        </button>
        <CrossfadeSwap swapKey={panes[i].id}>
          <div className="panel-inset w-full px-3 py-2.5">
            <span className="text-micro text-primary">{panes[i].label}</span>
            <p className="mt-1.5 text-xs text-muted-foreground">{panes[i].body}</p>
          </div>
        </CrossfadeSwap>
      </div>
    </Cell>
  );
}

/* — 08 · ExpandableCard — tool-call card pattern ——————— */
function ExpandableCardCell() {
  const [run, replay] = useReplay();
  const [open, setOpen] = useState(true);
  return (
    <Cell index={8} name="ExpandableCard" onReplay={replay}>
      <ExpandableCard
        key={run}
        open={open}
        onToggle={() => setOpen((o) => !o)}
        title="tool_call · fs.read"
        icon={<Wrench aria-hidden="true" />}
        accent="primary"
        defaultCollapsedLabel="collapsed"
        className="w-full"
      >
        <StaggerItem className="text-xs text-muted-foreground">
          args — path: src/app/page.tsx
        </StaggerItem>
        <StaggerItem className="text-xs text-muted-foreground">
          output — 42 lines read in 8ms
        </StaggerItem>
        <StaggerItem className="text-xs text-success">done · 8ms</StaggerItem>
      </ExpandableCard>
    </Cell>
  );
}

/* — 09 · MessageEntrance — chat message entrance ——————— */
function MessageEntranceCell() {
  const [run, replay] = useReplay();
  return (
    <Cell index={9} name="MessageEntrance" onReplay={replay}>
      <MessageEntrance key={run} className="w-full">
        <StaggerItem className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-[var(--shape-control)] border border-primary/30 bg-primary/15 text-micro-lg text-primary">
            S
          </span>
          <span className="text-xs font-medium text-foreground">SELFIMPULSE</span>
          <span className="text-micro text-muted-foreground">agent · just now</span>
        </StaggerItem>
        <StaggerItem className="mt-2 text-sm leading-relaxed text-foreground">
          Run finished clean — 3 tools executed, 0 errors. Artifacts are cooling in the workspace.
        </StaggerItem>
      </MessageEntrance>
    </Cell>
  );
}

/* — 10 · StatusMorph — animated status icon ——————— */
function StatusMorphCell() {
  const [run, replay] = useReplay();
  const order: TStatus[] = ["idle", "running", "done", "error"];
  const [i, setI] = useState(1);
  const status = order[i % order.length];
  return (
    <Cell index={10} name="StatusMorph" onReplay={replay}>
      <div key={run} className="flex w-full flex-col gap-3">
        <div className="flex items-center gap-3">
          <StatusMorph status={status} size={20} />
          <span className="text-micro text-muted-foreground">{status}</span>
          <button type="button" onClick={() => setI((v) => v + 1)} className={cn(DEMO_BUTTON, "ml-auto")}>
            Cycle
          </button>
        </div>
        <div className="flex gap-5 border-t border-border pt-3">
          {order.map((s) => (
            <div key={s} className="flex flex-col items-center gap-1.5">
              <StatusMorph status={s} size={14} />
              <span className="text-micro text-muted-foreground">{s}</span>
            </div>
          ))}
        </div>
      </div>
    </Cell>
  );
}

/* — 11 · DrawerSlide — in-app drawer ——————— */
function DrawerSlideCell() {
  const [run, replay] = useReplay();
  const [side, setSide] = useState<DrawerSide | null>(null);
  return (
    <Cell
      index={11}
      name="DrawerSlide"
      onReplay={() => {
        replay();
        setSide(null);
      }}
    >
      <div key={run} className="flex w-full flex-wrap gap-2">
        {(["left", "right", "bottom"] as const).map((s) => (
          <button key={s} type="button" onClick={() => setSide(s)} className={DEMO_BUTTON}>
            {s}
          </button>
        ))}
      </div>
      <DrawerSlide open={side !== null} side={side ?? "right"} onClose={() => setSide(null)}>
        <div className="p-4">
          <span className="text-micro text-primary">drawer · {side}</span>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Springs in on a soft settle with a blurred scrim behind it. Scrim click or Esc closes.
          </p>
        </div>
      </DrawerSlide>
    </Cell>
  );
}

/* — 12 · GlowingDivider — molten hairline ——————— */
function GlowingDividerCell() {
  const [run, replay] = useReplay();
  return (
    <Cell index={12} name="GlowingDivider" onReplay={replay}>
      <div key={run} className="flex w-full flex-col justify-center gap-3 py-4">
        <span className="text-micro text-muted-foreground">section · boundary</span>
        <GlowingDivider />
        <span className="text-micro text-muted-foreground">section · boundary</span>
      </div>
    </Cell>
  );
}

/* — 13 · PageReveal — boot → workspace handoff ——————— */
function PageRevealCell() {
  const [run, replay] = useReplay();
  const bones = ["boot", "shell", "workspace"];
  return (
    <Cell index={13} name="PageReveal" onReplay={replay}>
      <PageReveal key={run} active className="grid w-full grid-cols-3 gap-2">
        {bones.map((bone) => (
          <div
            key={bone}
            className="panel-inset flex h-14 items-center justify-center text-micro text-muted-foreground"
          >
            {bone}
          </div>
        ))}
      </PageReveal>
    </Cell>
  );
}

/* — 14 · TabTransition — direction-aware tab content ——————— */
function TabTransitionCell() {
  const [run, replay] = useReplay();
  const tabs = ["Spec", "Build", "Test"];
  const bodies = [
    "Three tools bound to the run context.",
    "Container image compiled in 4.2s.",
    "42 assertions · 0 failures.",
  ];
  const [i, setI] = useState(0);
  return (
    <Cell index={14} name="TabTransition" onReplay={replay}>
      <div key={run} className="w-full">
        <div className="panel-inset flex gap-1 p-1">
          {tabs.map((label, ti) => (
            <button
              key={label}
              type="button"
              onClick={() => setI(ti)}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs transition-colors",
                i === ti ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <TabTransition index={i} total={tabs.length} className="mt-3">
          <div className="panel-inset w-full px-3 py-2.5 text-xs text-muted-foreground">
            {bodies[i]}
          </div>
        </TabTransition>
      </div>
    </Cell>
  );
}

/* — 15 · GlassMorph — frosted glass condensing ——————— */
function GlassMorphCell() {
  const [run, replay] = useReplay();
  return (
    <Cell index={15} name="GlassMorph" onReplay={replay}>
      <GlassMorph key={run} className="w-full px-4 py-3">
        <span className="text-micro text-primary">pane · frosted</span>
        <p className="mt-1.5 text-xs leading-relaxed text-foreground/90">
          The glass condenses on mount — blur resolves, scale settles, the
          backdrop frost fades in through opacity.
        </p>
      </GlassMorph>
    </Cell>
  );
}

/* — 16 · CurtainReveal — sweeping mask ——————— */
function CurtainRevealCell() {
  const [run, replay] = useReplay();
  return (
    <Cell index={16} name="CurtainReveal" onReplay={replay}>
      <CurtainReveal key={run} className="w-full">
        <div className="panel-inset w-full px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <span className="text-primary">section · drawn open</span> — a
          clip-path wipe with a light band riding the leading edge.
        </div>
      </CurtainReveal>
    </Cell>
  );
}

/* — 17 · SharedAxisX — conveyor swap ——————— */
function SharedAxisXCell() {
  const panes = [
    { id: "one", label: "pane 1 · ore", body: "Stage one — the charge is loaded." },
    { id: "two", label: "pane 2 · melt", body: "Stage two — the crucible takes it." },
    { id: "three", label: "pane 3 · pour", body: "Stage three — the pour begins." },
  ];
  const [{ i, dir }, setStep] = useState<{
    i: number;
    dir: "forward" | "backward";
  }>({ i: 0, dir: "forward" });
  const go = (delta: number) =>
    setStep((s) => ({
      i: Math.min(panes.length - 1, Math.max(0, s.i + delta)),
      dir: delta >= 0 ? "forward" : "backward",
    }));
  return (
    <Cell index={17} name="SharedAxisX" onReplay={() => setStep({ i: 0, dir: "forward" })}>
      <div className="flex w-full flex-col gap-2">
        <div className="flex gap-2">
          <button type="button" onClick={() => go(-1)} className={DEMO_BUTTON}>
            Prev
          </button>
          <button type="button" onClick={() => go(1)} className={DEMO_BUTTON}>
            Next
          </button>
        </div>
        <SharedAxisX swapKey={panes[i].id} direction={dir}>
          <div className="panel-inset w-full px-3 py-2.5">
            <span className="text-micro text-primary">{panes[i].label}</span>
            <p className="mt-1.5 text-xs text-muted-foreground">{panes[i].body}</p>
          </div>
        </SharedAxisX>
      </div>
    </Cell>
  );
}

/* — 18 · ElasticScaleIn — bouncy pop ——————— */
function ElasticScaleInCell() {
  const [run, replay] = useReplay();
  return (
    <Cell index={18} name="ElasticScaleIn" onReplay={replay}>
      <div className="flex min-h-24 items-center justify-center">
        <ElasticScaleIn key={run}>
          <span className="inline-flex h-12 items-center rounded-2xl border border-primary/30 bg-primary/15 px-5 text-micro-lg text-primary">
            REWARD UNLOCKED
          </span>
        </ElasticScaleIn>
      </div>
    </Cell>
  );
}

/* — 19 · StaggerCascade — the deliberate cascade ——————— */
function StaggerCascadeCell() {
  const [run, replay] = useReplay();
  const steps = ["wake", "plan", "search", "read", "draft", "sign"];
  return (
    <Cell index={19} name="StaggerCascade" onReplay={replay}>
      <StaggerCascade key={run} className="flex flex-wrap gap-2">
        {steps.map((step, si) => (
          <CascadeItem key={step}>
            <span className="panel-inset px-2.5 py-1 text-xs text-muted-foreground">
              {String(si + 1).padStart(2, "0")} · {step}
            </span>
          </CascadeItem>
        ))}
      </StaggerCascade>
    </Cell>
  );
}

/* — 20 · TextFadeSwap — a word leaving, the next arriving ——————— */
function TextFadeSwapCell() {
  const words = ["Forging", "Tempered", "Signed", "Delivered"];
  const [index, setIndex] = useState(0);
  return (
    <Cell
      index={20}
      name="TextFadeSwap"
      onReplay={() => setIndex((value) => (value + 1) % words.length)}
    >
      <div className="flex w-full flex-col gap-1.5">
        <span className="text-micro text-muted-foreground">phase</span>
        <TextFadeSwap text={words[index]!} className="text-sm text-foreground" />
      </div>
    </Cell>
  );
}

export function TransitionsGallery() {
  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-col gap-2">
        <h2 className="text-micro-lg text-foreground">Motion Lab — Transitions</h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Twenty craft-level motion primitives on the EASING LAW — snappy, swift, and nothing
          over half a second. Reduced-motion preference collapses them to opacity-only.
        </p>
        <GlowingDivider className="mt-1" />
      </header>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <BlurRevealCell />
        <StaggerCell />
        <PanelCollapseCell />
        <MorphPillCell />
        <ScaleFadeInCell />
        <SlideInCell />
        <CrossfadeSwapCell />
        <ExpandableCardCell />
        <MessageEntranceCell />
        <StatusMorphCell />
        <DrawerSlideCell />
        <GlowingDividerCell />
        <PageRevealCell />
        <TabTransitionCell />
        <GlassMorphCell />
        <CurtainRevealCell />
        <SharedAxisXCell />
        <ElasticScaleInCell />
        <StaggerCascadeCell />
        <TextFadeSwapCell />
      </div>
    </section>
  );
}
