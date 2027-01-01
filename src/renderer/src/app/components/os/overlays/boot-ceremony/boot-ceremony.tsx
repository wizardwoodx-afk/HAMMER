"use client";

import { useEffect, useState } from "react";
import { NAV_BY_MODULE, RAIL_MODULES } from "@/lib/nav";
import { useBootCeremony, type CeremonyPhase } from "@/lib/stores/boot-ceremony-store";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { cn } from "@/lib/utils";
import "./boot-ceremony.css";

/* ============================================================================
   SELFIMPULSE — Boot ceremony
   The company's cold-start ritual, staged once per browser: the wordmark,
   a progress line, the stage report, the module grid switching on in waves,
   then the stage dissolves and hands the room to the shell. Every line is a
   true statement about this build - no invented counters. Any key or click
   skips the rest: the ceremony is hospitality, never a delay.
   ========================================================================= */

/* ——— the stage report, in arrival order — architecture, not telemetry ——— */
const KERNEL_LINES: { key: string; value: string }[] = [
  { key: "kernel", value: "selfimpulse-os · local-first" },
  { key: "runtime", value: "electron · sandboxed renderer" },
  { key: "bridge", value: "preload contract" },
  { key: "workspace", value: "opening the floor…" },
];

/* ——— the readout: the stage's own name, and how far through it we are ———
   The percentage is progress through the ceremony, nothing else. */
const PHASE_COPY: Record<CeremonyPhase, { key: string; pct: number }> = {
  idle: { key: "STARTING", pct: 8 },
  post: { key: "STARTING", pct: 8 },
  kernel: { key: "LOADING WORKSPACE", pct: 36 },
  modules: { key: "OPENING MODULES", pct: 72 },
  ready: { key: "READY", pct: 100 },
  done: { key: "READY", pct: 100 },
};

/* ——— the beat sheet, in milliseconds from curtain-up — short on purpose */
const BEATS = { kernel: 650, modules: 1350, ready: 1950, dissolve: 2250, done: 2620 };

/** The abridged beat sheet for operators who ask the OS to stay still. */
const REDUCED_BEATS = { kernel: 220, modules: 440, ready: 640, dissolve: 760, done: 920 };

export function BootCeremony() {
  const phase = useBootCeremony((s) => s.phase);
  const setPhase = useBootCeremony((s) => s.setPhase);
  const dismissed = phase === "idle" || phase === "done";
  const [dissolving, setDissolving] = useState(false);
  /* the app's motion mode wins over the OS setting (lib/use-app-reduced-motion) */
  const reduced = useAppReducedMotion();

  /* a finished ceremony leaves `dissolving` set; a replay would then start
     already dissolved. Once dismissed, the flag is reset for the next run. */
  useEffect(() => {
    if (!dismissed) return;
    setDissolving(false);
  }, [dismissed]);

  /* the beat sheet walks itself; a stray unmount clears every timer */
  useEffect(() => {
    if (dismissed) return;
    const beats = reduced ? REDUCED_BEATS : BEATS;
    const timers = [
      window.setTimeout(() => setPhase("kernel"), beats.kernel),
      window.setTimeout(() => setPhase("modules"), beats.modules),
      window.setTimeout(() => setPhase("ready"), beats.ready),
      window.setTimeout(() => setDissolving(true), beats.dissolve),
      window.setTimeout(() => setPhase("done"), beats.done),
    ];
    return () => timers.forEach(clearTimeout);
  }, [dismissed, reduced, setPhase]);

  /* ——— the skip: any key, any click — hospitality ends on request.
     A completed click (not pointerdown) so the dismissing press cannot
     fall through and activate whatever sits under the stage. ——— */
  useEffect(() => {
    if (dismissed) return;
    const skip = () => {
      setDissolving(false);
      setPhase("done");
    };
    window.addEventListener("keydown", skip);
    window.addEventListener("click", skip);
    return () => {
      window.removeEventListener("keydown", skip);
      window.removeEventListener("click", skip);
    };
  }, [dismissed, setPhase]);

  if (dismissed) return null;
  return <CeremonyStage phase={phase} dissolving={dissolving} />;
}

/* ————————————————————————————————————————————————————————
   The stage itself — split so the skip listener never
   re-subscribes on every phase tick.
   ———————————————————————————————————————————————————————— */

function CeremonyStage({
  phase,
  dissolving,
}: {
  phase: CeremonyPhase;
  dissolving: boolean;
}) {
  const copy = PHASE_COPY[phase] ?? PHASE_COPY.post;
  const ready = phase === "ready" || phase === "done";
  const showLog = phase !== "post";
  const showModules = phase === "modules" || ready;
  const modules = RAIL_MODULES.slice(0, 12);

  return (
    <>
      {/* the visual stage is one choreography; assistive tech gets the
          plain status sentence below instead of every tick */}
      <div
        className={cn("os-ceremony", dissolving && "os-ceremony-dissolving")}
        data-phase={phase}
        aria-hidden="true"
      >
        <div className="os-ceremony-inner">
          {/* the wordmark — the only word that is not mono vocabulary */}
          <div className="os-ceremony-word">SelfImpulse</div>

          {/* the line and its readout */}
          <div>
            <div className="os-ceremony-line">
              <div className="os-ceremony-line-fill" />
            </div>
            <div className="os-ceremony-readout mt-2">
              <span className="os-ceremony-readout-key" key={copy.key}>
                {copy.key}
              </span>
              <span className="os-ceremony-readout-pct">{copy.pct}%</span>
            </div>
          </div>

          {/* the stage report — the slots exist from the first frame so the
              stage never jumps as lines arrive */}
          <div className="os-ceremony-log">
            {showLog &&
              KERNEL_LINES.map((line, i) => (
                <div
                  key={line.key}
                  className="os-ceremony-log-line"
                  style={{ animationDelay: `${i * 90}ms` }}
                >
                  <span className="os-ceremony-log-key">{line.key}</span>
                  <span>{line.value}</span>
                </div>
              ))}
          </div>

          {/* the module grid — twelve real marks, switching on in waves */}
          <div className="os-ceremony-modules">
            {showModules &&
              modules.map((id, i) => {
                const delay = (i % 4) * 40 + Math.floor(i / 4) * 90;
                return (
                  <div
                    key={id}
                    className="os-ceremony-module"
                    style={{ animationDelay: `${delay}ms` }}
                  >
                    <span
                      className="os-ceremony-module-dot"
                      style={{ animationDelay: `${delay + 140}ms` }}
                    />
                    <span className="os-ceremony-module-label">
                      {NAV_BY_MODULE[id]?.label ?? id}
                    </span>
                  </div>
                );
              })}
          </div>

          {/* the skip line — hospitality, stated quietly at the exit */}
          <div className="os-ceremony-skip">press any key to skip</div>
        </div>
      </div>

      <p role="status" className="sr-only">
        {ready
          ? "SelfImpulse is ready."
          : "SelfImpulse is starting. Press any key to skip."}
      </p>
    </>
  );
}

export default BootCeremony;
