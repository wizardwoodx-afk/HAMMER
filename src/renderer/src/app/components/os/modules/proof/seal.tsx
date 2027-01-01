"use client";

/* The seal: a scalloped disc like pressed wax. How it is filled is the whole
   message, so it reads without its colour: solid with a tick, broken across,
   half filled, or an empty outline. */

import type { ProofSignoff, ProofStanding } from "@shared/desk";

const EDGE = (() => {
  const points = 14;
  let path = "";
  for (let index = 0; index <= 160; index += 1) {
    const angle = (index / 160) * Math.PI * 2;
    const radius = 14.200 + Math.cos(angle * points) * 0.9;
    path += `${index ? "L" : "M"}${(18 + Math.cos(angle) * radius).toFixed(2)} ${(18 + Math.sin(angle) * radius).toFixed(2)}`;
  }
  return `${path}Z`;
})();

const MARK: Record<ProofStanding, string> = {
  kept: "m12.500 18.400 3.900 3.700 7.300-7.900",
  missed: "m13.700 13.700 8.600 8.600M22.300 13.700l-8.600 8.600",
  unsure: "M14.900 15.300a3.200 3.200 0 1 1 4.700 2.800c-1 .6-1.600 1.100-1.600 2.300M18 23.800v.01",
  unchecked: "M14 18h8",
  broken: "m20.200 5.500-4.300 8.300 4.600 4.400-4.400 4.700 2.500 7.700",
};

export function Seal({ standing, signed, size, live }: { standing: ProofStanding; signed?: ProofSignoff["verdict"] | undefined; size: number; live?: boolean }) {
  /* a person's yes is an outside check too */
  const shown = signed === "accepted" ? "kept" : signed === "returned" ? "missed" : standing;
  return (
    <svg viewBox="0 0 36 36" width={size} height={size} className="si-seal" data-standing={shown} data-by={signed ? "you" : undefined} data-live={live || undefined} aria-hidden>
      <path className="wax" d={EDGE} />
      <circle className="rim" cx="18" cy="18" r="10.600" />
      <path className="mark" d={MARK[shown]} pathLength={1} />
    </svg>
  );
}
