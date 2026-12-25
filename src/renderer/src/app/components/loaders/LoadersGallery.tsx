"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import type { LoaderSpeed } from "./_primitives";
import { InlineActivity, OsLoader } from "./os-loader";
import { InlineShimmer } from "./inline-shimmer";
import { ProgressLoader } from "./progress-loader";
import { AgentPulseLoader } from "./agent-pulse-loader";
import { BeamLoader } from "./beam-loader";
import { CircuitLoader } from "./circuit-loader";
import { CompileLoader } from "./compile-loader";
import { CompassLoader } from "./compass-loader";
import { CountdownRingLoader } from "./countdown-ring-loader";
import { GearLoader } from "./gear-loader";
import { GlassRingLoader } from "./glass-ring-loader";
import { GridPulseLoader } from "./grid-pulse-loader";
import { HelixLoader } from "./helix-loader";
import { HelixStrandLoader } from "./helix-strand-loader";
import { HexSpinnerLoader } from "./hex-spinner-loader";
import { InfinityLoader } from "./infinity-loader";
import { LogStreamLoader } from "./log-stream-loader";
import { LiquidOrbLoader } from "./liquid-orb-loader";
import { MorphBlobLoader } from "./morph-blob-loader";
import { MorphOrbLoader } from "./morph-orb-loader";
import { NeuralLoader } from "./neural-loader";
import { OneCellLoader } from "./one-cell-loader";
import { OrbitalLoader } from "./orbital-loader";
import { PendulumLoader } from "./pendulum-loader";
import { PixelSortLoader } from "./pixel-sort-loader";
import { PrismBarLoader } from "./prism-bar-loader";
import { QuantumDotsLoader } from "./quantum-dots-loader";
import { RadarLoader } from "./radar-loader";
import { RadarPingLoader } from "./radar-ping-loader";
import { RippleLoader } from "./ripple-loader";
import { ScanLineLoader } from "./scan-line-loader";
import { SignalBarsLoader } from "./signal-bars-loader";
import { StackFlowLoader } from "./stack-flow-loader";
import { StreamLoader } from "./stream-loader";
import { TypewriterLoader } from "./typewriter-loader";
import { WaveformLoader } from "./waveform-loader";

interface LoaderEntry {
  name: string;
  description: string;
  Component: (props: {
    size?: number;
    speed?: LoaderSpeed;
  }) => React.JSX.Element;
}

const LOADERS: LoaderEntry[] = [
  { name: "Orbital", description: "counter-rotating satellites, gradient trails", Component: OrbitalLoader },
  { name: "Waveform", description: "staggered voice bars, sine phase", Component: WaveformLoader },
  { name: "Circuit", description: "pulse traversing the trace, nodes blink", Component: CircuitLoader },
  { name: "Grid Pulse", description: "diagonal light wave across the lattice", Component: GridPulseLoader },
  { name: "Morph Orb", description: "molten blob, breathing radii", Component: MorphOrbLoader },
  { name: "Scan Line", description: "scan bar reading stacked lines", Component: ScanLineLoader },
  { name: "Gear", description: "two gears meshed, counter-rotating", Component: GearLoader },
  { name: "Neural", description: "signals crossing a node mesh", Component: NeuralLoader },
  { name: "Stream", description: "tokens flowing into the forge", Component: StreamLoader },
  { name: "Compass", description: "needle sweep with spring settle", Component: CompassLoader },
  { name: "Pixel Sort", description: "scanlight sorting cells row by row", Component: PixelSortLoader },
  { name: "Ripple", description: "concentric rings expanding outward", Component: RippleLoader },
  { name: "Helix", description: "double helix, side elevation", Component: HelixLoader },
  { name: "Signal Bars", description: "acquiring signal, bar by bar", Component: SignalBarsLoader },
  { name: "Hex Spinner", description: "arc racing the hex perimeter", Component: HexSpinnerLoader },
  { name: "Countdown Ring", description: "progress ring with tick marks", Component: CountdownRingLoader },
  { name: "Log Stream", description: "agent logs on an infinite conveyor", Component: LogStreamLoader },
  { name: "Agent Pulse", description: "agent avatar heartbeat", Component: AgentPulseLoader },
  { name: "Typewriter", description: "status phrases typed and erased", Component: TypewriterLoader },
  { name: "Compile", description: "build checklist in a mini terminal", Component: CompileLoader },
  { name: "Beam", description: "energy packet on the wire", Component: BeamLoader },
  { name: "Radar", description: "sweep pinging two blips", Component: RadarLoader },
  { name: "Liquid Orb", description: "glass orb, counter-swirling currents", Component: LiquidOrbLoader },
  { name: "Glass Ring", description: "arc racing a polished rim, glints crossing", Component: GlassRingLoader },
  { name: "Prism Bar", description: "three spectral strands sorting across the track", Component: PrismBarLoader },
  { name: "Pendulum", description: "bob swinging between anchors, physical ease", Component: PendulumLoader },
  { name: "Infinity", description: "dot tracing the lemniscate path", Component: InfinityLoader },
  { name: "Morph Blob", description: "radius + volume wandering, inner light", Component: MorphBlobLoader },
  { name: "Radar Ping", description: "sonar halos pinging off a listening core", Component: RadarPingLoader },
  { name: "Quantum Dots", description: "four dots exchanging places, two directions", Component: QuantumDotsLoader },
  { name: "Helix Strand", description: "two strands weaving with depth", Component: HelixStrandLoader },
  { name: "Stack Flow", description: "queue plates falling down the slot", Component: StackFlowLoader },
  { name: "One Cell", description: "one cell breathing through its frame sequence", Component: OneCellLoader },
];

const SPEED_OPTIONS: { value: LoaderSpeed; label: string }[] = [
  { value: "slow", label: "Slow" },
  { value: "normal", label: "Normal" },
  { value: "fast", label: "Fast" },
];

/** The canonical in-service loaders above the shelf (OsLoader, InlineActivity,
 *  InlineShimmer, ProgressLoader). */
const IN_SERVICE_COUNT = 4;

/** Everything the Loaders tab shows, so the Motion Lab's tab count is derived
 *  from this shelf instead of a number that drifts. */
export const LOADER_COUNT = LOADERS.length + IN_SERVICE_COUNT;

const SIZE_OPTIONS = [24, 44, 64];

interface SegmentedControlProps<T extends string | number> {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}

function SegmentedControl<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: SegmentedControlProps<T>) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-micro text-muted-foreground">{label}</span>
      <div
        role="group"
        aria-label={label}
        className="panel-inset flex items-center gap-0.5 rounded-lg p-1"
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={String(option.value)}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={cn(
                "rounded-md px-2.5 py-1 text-micro transition-colors duration-200 ease-[var(--ease-snappy)]",
                active
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * LoadersGallery — the Motion Lab specimen shelf: every loader in the
 * module, rendered live with global speed and size controls.
 */
export function LoadersGallery() {
  const [speed, setSpeed] = useState<LoaderSpeed>("normal");
  const [size, setSize] = useState(44);

  return (
    <section className="flex w-full flex-col gap-5">
      {/* in service ─ the four loaders the product actually mounts. Everything
          below this strip is a specimen, kept for diagnostics. */}
      <div className="panel-surface flex flex-wrap items-center gap-x-8 gap-y-4 px-5 py-4">
        <div className="flex flex-col gap-1">
          <p className="text-micro text-primary">In service</p>
          <p className="text-[length:var(--t-11)] text-muted-foreground">
            The product&apos;s whole loader vocabulary ─ page, inline, stream and honest progress.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-7">
          <div className="flex items-center gap-3">
            <OsLoader label="Loading" />
            <div className="flex flex-col">
              <span className="text-micro text-foreground/75">OsLoader</span>
              <span className="text-[length:var(--t-11)] text-muted-foreground">page · panel</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <InlineActivity label="Working" />
            <div className="flex flex-col">
              <span className="text-micro text-foreground/75">InlineActivity</span>
              <span className="text-[length:var(--t-11)] text-muted-foreground">row · chip · control</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <InlineShimmer text="Writing" />
            <div className="flex flex-col">
              <span className="text-micro text-foreground/75">InlineShimmer</span>
              <span className="text-[length:var(--t-11)] text-muted-foreground">stream · short activity</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <ProgressLoader value={64} showValue label="Loading analytics" className="w-24" />
            <div className="flex flex-col">
              <span className="text-micro text-foreground/75">ProgressLoader</span>
              <span className="text-[length:var(--t-11)] text-muted-foreground">real value · honest</span>
            </div>
          </div>
        </div>
      </div>

      {/* lab toolbar */}
      <div className="panel-surface flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex flex-col gap-1">
          <p className="text-micro text-primary">Loaders</p>
          <p className="text-[length:var(--t-11)] text-muted-foreground">
            {LOADERS.length} specimens · {IN_SERVICE_COUNT} in service · warm charcoal, molten amber
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <SegmentedControl
            label="Speed"
            options={SPEED_OPTIONS}
            value={speed}
            onChange={setSpeed}
          />
          <SegmentedControl
            label="Size"
            options={SIZE_OPTIONS.map((value) => ({
              value,
              label: String(value),
            }))}
            value={size}
            onChange={setSize}
          />
        </div>
      </div>

      {/* specimen grid */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
        {LOADERS.map(({ name, description, Component }) => (
          <div
            key={name}
            className="panel-surface flex flex-col items-center gap-4 p-5 transition-colors duration-200 ease-[var(--ease-snappy)] hover:border-primary/25"
          >
            <Component size={size} speed={speed} />
            <div className="flex flex-col items-center gap-1.5 text-center">
              <span className="text-micro text-foreground/75">{name}</span>
              <span className="text-[length:var(--t-11)] leading-snug text-muted-foreground">
                {description}
              </span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
