/* Shared number voices for the agent-ui patterns: token counts, spans and
   percentages. Pure functions - the components own their labels, these own
   the digits. Nothing here rounds up a value into a claim it cannot back. */

/** Compact token count: 940 → "940", 12_400 → "12.4k", 1_240_000 → "1.24m". */
export function formatTokens(value: number): string {
  const n = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  const m = n / 1_000_000;
  return `${m >= 100 ? Math.round(m) : Number(m.toFixed(2))}m`;
}

/** A span in the calm voice: 850 → "850ms", 4_200 → "4.2s", 125_000 → "2m 05s". */
export function formatSpan(ms: number): string {
  const n = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  if (n < 1000) return `${n}ms`;
  const seconds = n / 1000;
  if (seconds < 60) return `${Number(seconds.toFixed(1))}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${String(rest).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Whole percent with the honest under-one case: 0.4 → "<1%", 92.25 → "92%". */
export function formatPercent(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0%";
  if (value < 1) return "<1%";
  return `${Math.round(value)}%`;
}
