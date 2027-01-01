"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bot, Cpu, Orbit, RefreshCw, Terminal, Wrench } from '@/components/ui/icons';

import { cn } from "@/lib/utils";

import { AnimatedBeam } from "./animated-beam";
import { AuroraBackground } from "./aurora-background";
import { AuroraSweep } from "./aurora-sweep";
import { BorderBeam } from "./border-beam";
import { ConnectionWires } from "./connection-wires";
import { CountMorph } from "./count-morph";
import { CursorGlow } from "./cursor-glow";
import { DepthFloat } from "./depth-float";
import { DotField } from "./dot-field";
import { ElasticPop } from "./elastic-pop";
import { FlickeringCells } from "./flickering-cells";
import { GlowPulse } from "./glow-pulse";
import { GradientOrbit } from "./gradient-orbit";
import { GradientText } from "./gradient-text";
import { GridLines } from "./grid-lines";
import { LiquidDrop } from "./liquid-drop";
import { MagneticWrapper } from "./magnetic-wrapper";
import { Marquee } from "./marquee";
import { MeteorShower } from "./meteor-shower";
import { NoiseOverlay } from "./noise-overlay";
import { NumberTicker } from "./number-ticker";
import { OrbitingSystem } from "./orbiting-system";
import { ParticleField } from "./particle-field";
import { PrismBeam } from "./prism-beam";
import {
  Equalizer,
  HoverLift,
  MagneticGlow,
  Ripple,
  ShineHeadline,
  StaggerWords,
} from "./premium-motion";
import { Scanlines } from "./scanlines";
import { ShimmerProgress } from "./shimmer-progress";
import { ShimmerText } from "./shimmer-text";
import { ShimmerWave } from "./shimmer-wave";
import { SpotlightCard } from "./spotlight-card";
import { TextScramble } from "./text-scramble";
import { TiltCard } from "./tilt-card";
import { TypingText } from "./typing-text";

export interface AnimationsGalleryProps {
  className?: string;
}

/* ————————————————————————— showroom scaffolding ————————————————————————— */

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="text-micro text-muted-foreground">{title}</span>
        <div className="h-px flex-1 bg-border" />
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
  );
}

function Stage({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="panel-inset relative h-40 overflow-hidden">
      <span className="text-micro absolute left-3 top-2.5 z-10 text-muted-foreground">{name}</span>
      {children}
    </div>
  );
}

function Cell({
  name,
  hint,
  className,
  children,
}: {
  name: string;
  hint: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("panel-surface flex flex-col gap-4 p-5", className)}>
      <div className="flex flex-col gap-1.5">
        <span className="text-micro text-muted-foreground">{name}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      {children}
    </div>
  );
}

function DemoButton({
  onClick,
  active = false,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "keycap-edge inline-flex h-8 items-center gap-2 rounded-md border border-border bg-secondary px-3 text-micro transition-colors",
        active ? "text-primary" : "text-muted-foreground hover:text-primary",
      )}
    >
      {children}
    </button>
  );
}

/* ————————————————————————— interactive demos ————————————————————————— */

const MARQUEE_TOKENS = [
  "forge.agent.spawn",
  "tool:web_search",
  "ctx 128k",
  "temp 0.70",
  "guardrails ok",
  "latency 41ms",
  "tokens 12.4k",
  "eval 0.94",
  "selfimpulse.v2",
  "trace on",
];

function ProgressDemo() {
  const [value, setValue] = useState(0.12);
  useEffect(() => {
    const id = setInterval(() => {
      setValue((v) => (v >= 1 ? 0 : Math.min(1, v + 0.06 + Math.random() * 0.14)));
    }, 850);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex flex-col gap-3">
      <ShimmerProgress value={value} showLabel />
      <ShimmerProgress value={value} tone="success" />
      <span className="text-micro text-muted-foreground">AUTO-CYCLE</span>
    </div>
  );
}

function TickerDemo() {
  const [value, setValue] = useState(4821);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end justify-between gap-4">
        <NumberTicker value={value} className="text-3xl font-semibold" />
        <DemoButton onClick={() => setValue(Math.floor(200 + Math.random() * 140_000))}>
          <RefreshCw className="size-3" />
          RE-SAMPLE
        </DemoButton>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-micro text-muted-foreground">FIXED 1D</span>
        <NumberTicker value={value / 1000} decimals={1} className="text-sm" />
      </div>
    </div>
  );
}

function ScrambleDemo() {
  const [nonce, setNonce] = useState(0);
  return (
    <div className="flex items-center justify-between gap-4">
      <TextScramble key={nonce} text="SYSTEM NOMINAL" trigger={nonce} />
      <DemoButton onClick={() => setNonce((n) => n + 1)}>
        <RefreshCw className="size-3" />
        REPLAY
      </DemoButton>
    </div>
  );
}

function ElasticPopDemo() {
  const [nonce, setNonce] = useState(0);
  return (
    <div className="flex h-24 items-center justify-center gap-4">
      <ElasticPop key={nonce}>
        <span className="os-glass-inset inline-flex h-11 items-center rounded-2xl border border-border bg-secondary px-5 text-micro text-foreground">
          LANDED
        </span>
      </ElasticPop>
      <DemoButton onClick={() => setNonce((n) => n + 1)}>
        <RefreshCw className="size-3" />
        REPOP
      </DemoButton>
    </div>
  );
}

function CountMorphDemo() {
  const [value, setValue] = useState(4821);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end justify-between gap-4">
        <CountMorph value={value} className="text-3xl font-semibold" />
        <DemoButton onClick={() => setValue(Math.floor(200 + Math.random() * 140_000))}>
          <RefreshCw className="size-3" />
          RESAMPLE
        </DemoButton>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-micro text-muted-foreground">THROUGHPUT</span>
        <CountMorph value={value / 1000} decimals={1} className="text-sm" />
      </div>
    </div>
  );
}

function CursorGlowDemo() {
  const [on, setOn] = useState(false);
  return (
    <Cell name="CURSOR GLOW" hint="global spotlight · mount at app root">
      <div className="flex items-center justify-between">
        <DemoButton onClick={() => setOn((v) => !v)} active={on}>
          <span className={cn("size-1.5 rounded-full", on ? "bg-primary" : "bg-muted-foreground/50")} />
          {on ? "DISABLE" : "ENABLE"}
        </DemoButton>
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={on ? "on" : "off"}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className={cn("font-mono text-xs", on ? "text-primary" : "text-muted-foreground")}
          >
            {on ? "spotlight active" : "spotlight idle"}
          </motion.span>
        </AnimatePresence>
      </div>
      {on && <CursorGlow />}
    </Cell>
  );
}

/* ————————————————————————— the gallery ————————————————————————— */

/**
 * Motion Lab showcase — every ambient / kinetic primitive from the animations
 * module staged in token-pure panels. Takes no required props.
 */
export function AnimationsGallery({ className }: AnimationsGalleryProps) {
  return (
    <div className={cn("flex flex-col gap-8", className)}>
      <header className="flex flex-col gap-1.5">
        <ShimmerText as="div" className="text-2xl font-semibold tracking-tight">
          Motion Lab · Atmosphere Layer
        </ShimmerText>
        <p className="text-xs text-muted-foreground">
          25 ambient + kinetic primitives — hover, move and click to interrogate.
        </p>
      </header>

      <Section title="AMBIENT FIELD">
        <Stage name="DOT FIELD">
          <DotField />
        </Stage>
        <Stage name="GRID LINES">
          <GridLines />
        </Stage>
        <Stage name="NOISE OVERLAY">
          <NoiseOverlay />
        </Stage>
        <Stage name="SCANLINES">
          <span className="text-micro absolute inset-0 z-[2] grid place-items-center text-muted-foreground">
            SYNC 60 HZ
          </span>
          <Scanlines intensity="medium" />
        </Stage>
        <Stage name="AURORA">
          <AuroraBackground />
        </Stage>
        <Stage name="METEOR SHOWER">
          <MeteorShower count={5} />
        </Stage>
        <Stage name="PARTICLE FIELD">
          <ParticleField count={48} />
        </Stage>
        <Stage name="FLICKERING CELLS">
          <FlickeringCells />
        </Stage>
      </Section>

      <Section title="STRUCTURAL MOTION">
        <Cell name="BORDER BEAM" hint="conic beam riding the ring mask">
          <BorderBeam>
            <div className="panel-inset flex h-24 items-center justify-center" style={{ borderRadius: "inherit" }}>
              <span className="font-mono text-xs text-muted-foreground">agent.deploy( )</span>
            </div>
          </BorderBeam>
        </Cell>
        <Stage name="ANIMATED BEAM">
          <AnimatedBeam points={{ x1: 10, y1: 30, x2: 190, y2: 92 }} />
        </Stage>
        <Stage name="CONNECTION WIRES">
          <ConnectionWires />
        </Stage>
        <Cell name="ORBITING SYSTEM" hint="dashed rings · counter-rotated nodes">
          <div className="flex items-center justify-center py-1">
            <OrbitingSystem
              radius={26}
              items={[
                <Cpu key="cpu" className="size-3.5 text-primary" />,
                <Bot key="bot" className="size-3.5 text-primary" />,
                <Wrench key="wrench" className="size-3.5 text-primary" />,
                <Terminal key="terminal" className="size-3.5 text-primary" />,
              ]}
            >
              <Orbit className="size-4 text-primary" />
            </OrbitingSystem>
          </div>
        </Cell>
        <Cell name="SHIMMER PROGRESS" hint="spring fill with traveling shine">
          <ProgressDemo />
        </Cell>
        <Cell
          name="MARQUEE"
          hint="linear loop · edge fades · hover to pause"
          className="md:col-span-2 lg:col-span-3"
        >
          <Marquee speedSec={26}>
            {MARQUEE_TOKENS.map((token) => (
              <span key={token} className="flex items-center gap-2 pr-8">
                <span className="size-1 rounded-full bg-primary/70" />
                <span className="text-micro text-muted-foreground">{token}</span>
              </span>
            ))}
          </Marquee>
        </Cell>
      </Section>

      <Section title="TYPE & NUMERICS">
        <Cell name="SHIMMER TEXT" hint="sheen sweep through gradient-clip glyphs">
          <ShimmerText as="div" className="text-2xl font-semibold tracking-tight">
            Molten Amber Core
          </ShimmerText>
        </Cell>
        <Cell name="GRADIENT TEXT" hint="two-stop token ramp">
          <div className="flex flex-col gap-2">
            <GradientText className="text-2xl font-semibold tracking-tight">Molten to Verdant</GradientText>
            <GradientText from="warning" to="destructive" className="text-sm font-medium tracking-tight">
              Thermal margin exceeded
            </GradientText>
          </div>
        </Cell>
        <Cell name="NUMBER TICKER" hint="duration spring · compact past 10k">
          <TickerDemo />
        </Cell>
        <Cell name="TYPING TEXT" hint="type · hold · delete · advance">
          <div className="flex h-8 items-center">
            <TypingText
              phrases={["forging agent plan", "routing 4 tools", "compiling eval set", "awaiting operator"]}
              className="text-sm text-foreground"
            />
          </div>
        </Cell>
        <Cell name="TEXT SCRAMBLE" hint="left-to-right glyph resolution">
          <ScrambleDemo />
        </Cell>
      </Section>

      <Section title="POINTER REACTIVITY">
        <SpotlightCard className="flex min-h-40 flex-col justify-between p-5">
          <span className="text-micro text-muted-foreground">SPOTLIGHT CARD</span>
          <div className="flex flex-col gap-1">
            <p className="text-base font-semibold">Agent 0042 · idle</p>
            <p className="text-xs text-muted-foreground">spring-tracked radial + warm border on hover</p>
          </div>
        </SpotlightCard>
        <Cell name="MAGNETIC WRAPPER" hint="proximity pull · springs home">
          <div className="flex h-24 items-center justify-center">
            <MagneticWrapper>
              <span className="keycap-edge inline-flex h-10 items-center rounded-md border border-border bg-secondary px-4 text-micro text-muted-foreground">
                PULL ME
              </span>
            </MagneticWrapper>
          </div>
        </Cell>
        <TiltCard>
          <div className="flex h-44 flex-col justify-between p-5">
            <span className="text-micro text-muted-foreground">TILT CARD</span>
            <p className="text-xs text-muted-foreground">pointer-driven 3D tilt + glare sweep</p>
          </div>
        </TiltCard>
        <Cell name="GLOW PULSE" hint="the status primitive · four tones">
          <div className="flex flex-col gap-3">
            <GlowPulse label="agent live" />
            <GlowPulse tone="success" label="eval passed" />
            <GlowPulse tone="warning" label="temp 71c" />
            <GlowPulse tone="destructive" label="tool error" />
          </div>
        </Cell>
        <CursorGlowDemo />
      </Section>

      <Section title="THE 2026 WAVE · PREMIUM MOTION">
        <Cell name="RIPPLE" hint="one ring per press · born at the pointer">
          <div className="flex h-24 items-center justify-center">
            <Ripple>
              <button
                type="button"
                className="keycap-edge inline-flex h-11 items-center gap-2 rounded-[var(--shape-control)] border border-border bg-secondary px-6 text-micro text-muted-foreground transition-colors hover:text-foreground active:scale-95"
              >
                PRESS ANYWHERE
              </button>
            </Ripple>
          </div>
        </Cell>
        <Cell name="SHINE HEADLINE" hint="a glint sweeps the serif on its own clock">
          <div className="flex h-24 flex-col items-center justify-center gap-1">
            <ShineHeadline as="p" className="font-serif text-[length:var(--t-28)] italic leading-tight">
              The foundry never sleeps
            </ShineHeadline>
            <span className="text-micro text-muted-foreground">PERIOD 5.2S · EASE-SMOOTH</span>
          </div>
        </Cell>
        <Cell name="EQUALIZER" hint="four bars · the glyph of liveness">
          <div className="flex h-24 flex-col items-center justify-center gap-2.5">
            <Equalizer className="text-ring" height={22} label="session live" />
            <div className="flex items-center gap-3 text-micro text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Equalizer height={8} label="running" /> RUNNING
              </span>
              <span className="flex items-center gap-1.5">
                <Equalizer height={8} paused label="paused" /> PAUSED
              </span>
            </div>
          </div>
        </Cell>
        <Cell name="HOVER LIFT" hint="2px rise · shadow deepens · settles on press">
          <div className="flex h-24 items-center justify-center">
            <HoverLift className="panel-inset rounded-2xl px-5 py-4">
              <p className="text-[length:var(--t-13)] font-medium">Company pulse</p>
              <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">hover — it floats</p>
            </HoverLift>
          </div>
        </Cell>
        <Cell name="STAGGER WORDS" hint="the headline arrives one word at a time">
          <StaggerDemo />
        </Cell>
        <Cell name="MAGNETIC GLOW" hint="the glow follows the pointer across the surface">
          <MagneticGlow className="panel-inset flex h-24 items-center justify-center rounded-2xl">
            <p className="text-[length:var(--t-13)] font-medium">Sweep me</p>
          </MagneticGlow>
        </Cell>
      </Section>

      <Section title="THE THIRD WAVE · MATTER & DEPTH">
        <Cell name="LIQUID DROP" hint="molten radius morph · wandering caustic">
          <div className="flex h-24 items-center justify-center">
            <LiquidDrop size={64} />
          </div>
        </Cell>
        <Cell name="PRISM BEAM" hint="three spectral strands crossing one hairline">
          <div className="flex h-24 flex-col items-center justify-center gap-4">
            <PrismBeam />
            <span className="text-micro text-muted-foreground">RING · WARNING · SUCCESS</span>
          </div>
        </Cell>
        <Stage name="AURORA SWEEP">
          <AuroraSweep />
          <span className="text-micro absolute inset-0 z-[2] grid place-items-center text-muted-foreground">
            BAND DRIFT · 17S / 23S / 29S
          </span>
        </Stage>
        <Cell name="ELASTIC POP" hint="elastic curve · baked settle wobble">
          <ElasticPopDemo />
        </Cell>
        <Cell name="GRADIENT ORBIT" hint="conic comet trail · breathing focus">
          <div className="flex h-24 items-center justify-center">
            <GradientOrbit size={72} />
          </div>
        </Cell>
        <Cell name="SHIMMER WAVE" hint="one amplitude wave traveling the row">
          <div className="flex h-24 flex-col items-center justify-center gap-3">
            <ShimmerWave className="text-primary" height={22} />
            <ShimmerWave height={12} className="text-muted-foreground" period={2.2} />
          </div>
        </Cell>
        <Cell name="DEPTH FLOAT" hint="3D micro-drift · shadow breathes in sync">
          <div className="flex h-28 items-center justify-center [perspective:800px]">
            <DepthFloat>
              <div className="os-elev-2 flex h-16 w-40 items-center justify-center rounded-2xl border border-border bg-card">
                <span className="font-serif text-sm italic text-foreground">the hero object</span>
              </div>
            </DepthFloat>
          </div>
        </Cell>
        <Cell name="COUNT MORPH" hint="crossfade + slide-up · tabular columns">
          <CountMorphDemo />
        </Cell>
      </Section>
    </div>
  );
}

/* ——— the stagger, with its own replay — one key change, one arrival ——— */

function StaggerDemo() {
  const [run, setRun] = useState(0);
  return (
    <div className="flex h-24 flex-col items-center justify-center gap-2">
      <StaggerWords
        key={run}
        as="p"
        className="font-serif text-[length:var(--t-22)] italic leading-tight"
        text="What shall we forge today?"
      />
      <button
        type="button"
        onClick={() => setRun((r) => r + 1)}
        className="keycap-edge inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-secondary px-3 text-micro text-muted-foreground transition-colors hover:text-foreground active:scale-95"
      >
        REPLAY
      </button>
    </div>
  );
}
