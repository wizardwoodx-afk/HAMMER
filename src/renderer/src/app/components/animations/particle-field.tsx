"use client";

import { useEffect, useRef } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { useIdle } from "@/lib/use-idle";

export interface ParticleFieldProps {
  /** Number of dust particles (default ~60). */
  count?: number;
  /** Enable cursor repulsion (default true). */
  interactive?: boolean;
  className?: string;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
  white: boolean;
}

const WHITE_DUST = "rgba(255, 255, 255, 0.9)";
const PRIMARY_FALLBACK = "rgba(255, 255, 255, 0.85)";
const REPEL_RADIUS = 110;

/**
 * Canvas warm-dust field — particles drift up-left with sine sway and soft
 * glow; the cursor gently repels them (lerped tracking). DPR-capped at 2,
 * paused on document.hidden and while offscreen, sized to its parent.
 */
export function ParticleField({ count = 60, interactive = true, className }: ParticleFieldProps) {
  const reduced = useAppReducedMotion();
  const idle = useIdle();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const primary =
      getComputedStyle(document.documentElement).getPropertyValue("--primary").trim() || PRIMARY_FALLBACK;

    let width = 1;
    let height = 1;
    let particles: Particle[] = [];
    let raf = 0;
    let running = false;
    let inView = true;
    let last = performance.now();
    const pointer = { x: -9999, y: -9999, tx: -9999, ty: -9999 };

    const spawn = (initial: boolean): Particle => ({
      x: Math.random() * width,
      y: initial ? Math.random() * height : height + Math.random() * 24,
      vx: -(2 + Math.random() * 6),
      vy: -(7 + Math.random() * 11),
      radius: 0.6 + Math.random() * 1.2,
      swayAmp: 4 + Math.random() * 14,
      swayFreq: 0.15 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.22 + Math.random() * 0.45,
      white: Math.random() < 0.22,
    });

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number) => {
      const t = now / 1000;
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        const sway = Math.sin(t * p.swayFreq * Math.PI * 2 + p.phase) * p.swayAmp;
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.white ? WHITE_DUST : primary;
        ctx.shadowColor = primary;
        ctx.shadowBlur = p.white ? 0 : 8;
        ctx.beginPath();
        ctx.arc(p.x + sway, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    };

    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      pointer.x += (pointer.tx - pointer.x) * 0.14;
      pointer.y += (pointer.ty - pointer.y) * 0.14;

      for (const p of particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.01 && d2 < REPEL_RADIUS * REPEL_RADIUS) {
          const d = Math.sqrt(d2);
          const push = (1 - d / REPEL_RADIUS) * 70 * dt;
          p.x += (dx / d) * push;
          p.y += (dy / d) * push;
        }

        if (p.y < -24 || p.x < -24) Object.assign(p, spawn(false));
      }

      draw(now);
      raf = requestAnimationFrame(step);
    };

    const start = () => {
      if (running || reduced || idle || !inView || document.hidden) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(step);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    resize();
    particles = Array.from({ length: Math.max(1, count) }, () => spawn(true));

    if (reduced) {
      draw(performance.now());
      return;
    }

    const ro = new ResizeObserver(() => {
      resize();
      draw(performance.now());
    });
    ro.observe(canvas);

    const io = new IntersectionObserver(
      (entries) => {
        inView = entries[0]?.isIntersecting ?? true;
        if (inView) start();
        else stop();
      },
      { threshold: 0 },
    );
    io.observe(canvas);

    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const onPointer = interactive
      ? (e: PointerEvent) => {
          const rect = canvas.getBoundingClientRect();
          pointer.tx = e.clientX - rect.left;
          pointer.ty = e.clientY - rect.top;
        }
      : null;
    if (onPointer) window.addEventListener("pointermove", onPointer, { passive: true });

    start();

    return () => {
      stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      if (onPointer) window.removeEventListener("pointermove", onPointer);
    };
  }, [count, interactive, reduced, idle]);

  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}>
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
