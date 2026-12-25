"use client";

/* ============================================================================
   The four places, drawn for this column. Each glyph has one part that can
   move, and it moves when you point at it: a door, a hand, a voice, a pulse.
   ========================================================================= */

import type { ReactNode } from "react";

function Glyph({ children, name }: { children: ReactNode; name: string }) {
  return (
    <svg viewBox="0 0 18 18" width="17" height="17" className="si-glyph shrink-0" data-glyph={name} aria-hidden>
      {children}
    </svg>
  );
}

const DRAWN: Record<string, ReactNode> = {
  /* a sheet on a clipboard, with one line ticked off */
  desk: (
    <>
      <path className="fill" d="M3.4 5.300A1.900 1.900 0 0 1 5.300 3.400h7.400a1.900 1.900 0 0 1 1.900 1.900v7.800a1.900 1.900 0 0 1-1.900 1.900H5.300a1.900 1.900 0 0 1-1.900-1.900Z" />
      <path d="M3.4 5.300A1.900 1.900 0 0 1 5.300 3.400h7.400a1.900 1.900 0 0 1 1.900 1.900v7.800a1.900 1.900 0 0 1-1.900 1.900H5.300a1.900 1.900 0 0 1-1.900-1.900Z" />
      <path d="M7 3.400h4M6.200 11.900h3.400" />
      <path className="part" d="m6.200 7.900 1.500 1.400 3.600-3.100" />
    </>
  ),
  /* a wax seal with its ribbon */
  proof: (
    <>
      <path d="m6.400 10.900-1.100 4.300L9 13.500l3.700 1.700-1.100-4.300" />
      <circle className="fill" cx="9" cy="7.300" r="4.600" />
      <circle cx="9" cy="7.300" r="4.600" />
      <path className="part" d="m7.200 7.400 1.300 1.200 2.300-2.300" />
    </>
  ),
  home: (
    <>
      <path className="fill" d="M3 7.6 9 2.9l6 4.700V13.400a1.9 1.9 0 0 1-1.9 1.900H4.900A1.9 1.9 0 0 1 3 13.400Z" />
      <path d="M3 7.6 9 2.900l6 4.700V13.400a1.9 1.9 0 0 1-1.9 1.900H4.900A1.9 1.9 0 0 1 3 13.400Z" />
      <path className="part" d="M7.3 15.300v-3.600a1.7 1.7 0 0 1 3.4 0v3.6" />
    </>
  ),
  live: (
    <>
      <path className="bar" d="M3 7.400v3.2" />
      <path className="bar" d="M7 4.200v9.6" />
      <path className="bar" d="M11 6.200v5.6" />
      <path className="bar" d="M15 3.200v11.6" />
    </>
  ),
  schedule: (
    <>
      <circle className="fill" cx="9" cy="9" r="6.3" />
      <circle cx="9" cy="9" r="6.3" />
      <path className="part" d="M9 5.600V9l2.3 1.5" />
    </>
  ),
  sessions: (
    <>
      <path className="fill" d="M2.7 6.300a2.7 2.7 0 0 1 2.7-2.700h4.700a2.7 2.7 0 0 1 2.7 2.700v1.800a2.7 2.7 0 0 1-2.7 2.700H7.200l-2.6 2v-2.100a2.7 2.7 0 0 1-1.9-2.600Z" />
      <path d="M2.7 6.300a2.7 2.7 0 0 1 2.7-2.700h4.700a2.7 2.7 0 0 1 2.7 2.700v1.800a2.7 2.7 0 0 1-2.7 2.700H7.200l-2.6 2v-2.100a2.7 2.7 0 0 1-1.9-2.600Z" />
      <path className="part" d="M15.3 8.200v2.700a2.4 2.4 0 0 1-1.7 2.300v1.900l-2.3-1.800H9.6" />
    </>
  ),
};

export function PlaceGlyph({ id, fallback }: { id: string; fallback: ReactNode }) {
  const drawn = DRAWN[id];
  return drawn ? <Glyph name={id}>{drawn}</Glyph> : <>{fallback}</>;
}
