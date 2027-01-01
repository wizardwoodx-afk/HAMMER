"use client";

/* ============================================================================
   SELFIMPULSE — Ambient aurora
   ----------------------------------------------------------------------------
   The living layer of the shell: two impossibly soft light washes — one
   anchored top-left, one breathing above the fold — drifting on a very
   slow loop (40s+), tinted by the theme's own accent at whisper opacity.
   It is never data, never chrome, never interactive: the room simply has
   weather now. Reduced motion stills the drift entirely.
   ========================================================================= */

export function AmbientAurora() {
  return (
    <div
      aria-hidden
      className="os-aurora pointer-events-none fixed inset-0 z-0 overflow-hidden"
    >
      <span className="os-aurora-wash os-aurora-a" />
      <span className="os-aurora-wash os-aurora-b" />
    </div>
  );
}
