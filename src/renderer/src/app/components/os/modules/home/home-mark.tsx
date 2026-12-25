"use client";

import { useEffect, useRef } from "react";
import { motionIsReduced } from "@/lib/motion/reduced";

/* ============================================================================
   HOME: the mark, awake
   ----------------------------------------------------------------------------
   Nine beads on springs. They lean toward the pointer and rise under it, a
   press sends a ring through them, and each key typed into the message box
   passes along the diagonal. Light always falls from the pointer's side. The
   loop runs only while something is moving; an idle Home costs nothing.
   ========================================================================= */

const GAP = 36;
const REACH = 210;
const STIFFNESS = 170;
const DAMPING = 17;

interface Bead {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export function HomeMark() {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const dots = [...el.children] as HTMLElement[];
    const beads: Bead[] = dots.map(() => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }));
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    let last = 0;

    const step = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000 || 0.016);
      last = now;
      const box = el.getBoundingClientRect();
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      let moving = false;
      beads.forEach((bead, i) => {
        const homeX = cx + ((i % 3) - 1) * GAP;
        const homeY = cy + (Math.floor(i / 3) - 1) * GAP;
        const dx = pointer ? pointer.x - homeX : 0;
        const dy = pointer ? pointer.y - homeY : 0;
        const distance = Math.hypot(dx, dy) || 1;
        const pull = pointer ? Math.max(0, 1 - distance / REACH) ** 2 : 0;
        const tx = (dx / distance) * pull * 5;
        const ty = (dy / distance) * pull * 5;
        bead.vx += ((tx - bead.x) * STIFFNESS - bead.vx * DAMPING) * dt;
        bead.vy += ((ty - bead.y) * STIFFNESS - bead.vy * DAMPING) * dt;
        bead.vz += ((pull - bead.z) * STIFFNESS - bead.vz * DAMPING) * dt;
        bead.x += bead.vx * dt;
        bead.y += bead.vy * dt;
        bead.z += bead.vz * dt;
        const rest = Math.abs(tx - bead.x) + Math.abs(ty - bead.y) + Math.abs(pull - bead.z) * 20;
        if (rest + Math.abs(bead.vx) + Math.abs(bead.vy) + Math.abs(bead.vz) * 20 > 0.05) moving = true;
        const dot = dots[i]!;
        dot.style.transform = `translate(${bead.x.toFixed(2)}px, ${bead.y.toFixed(2)}px) scale(${(1 + bead.z * 0.42).toFixed(3)})`;
        dot.style.setProperty("--up", Math.max(0, Math.min(1, bead.z)).toFixed(3));
        const lean = pointer ? Math.min(1, distance / 160) : 0;
        dot.style.setProperty("--sx", `${(38 + (dx / distance) * lean * 24).toFixed(1)}%`);
        dot.style.setProperty("--sy", `${(28 + (dy / distance) * lean * 24).toFixed(1)}%`);
      });
      frame = moving ? requestAnimationFrame(step) : 0;
    };
    const wake = () => {
      if (frame || motionIsReduced()) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    };
    const kick = (i: number, force: number, after: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        beads[i]!.vz += force;
        wake();
      }, after);
      timers.add(timer);
    };

    const onMove = (event: PointerEvent) => {
      const box = el.getBoundingClientRect();
      const inReach =
        Math.hypot(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2) < REACH + 60;
      if (!inReach && !pointer) return;
      pointer = inReach ? { x: event.clientX, y: event.clientY } : null;
      wake();
    };
    const onPress = (event: PointerEvent) => {
      if (motionIsReduced() || !pointer) return;
      const box = el.getBoundingClientRect();
      beads.forEach((_, i) => {
        const x = box.left + box.width / 2 + ((i % 3) - 1) * GAP;
        const y = box.top + box.height / 2 + (Math.floor(i / 3) - 1) * GAP;
        const away = Math.hypot(event.clientX - x, event.clientY - y);
        kick(i, 11 * Math.max(0.25, 1 - away / 260), away * 1.5);
      });
    };
    const onType = () => {
      if (motionIsReduced()) return;
      beads.forEach((_, i) => kick(i, 3.4, ((i % 3) + Math.floor(i / 3)) * 38));
    };
    addEventListener("pointermove", onMove, { passive: true });
    addEventListener("pointerdown", onPress, { passive: true });
    document.addEventListener("input", onType);
    return () => {
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerdown", onPress);
      document.removeEventListener("input", onType);
    };
  }, []);

  return (
    <div ref={root} className="si-beads">
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}
