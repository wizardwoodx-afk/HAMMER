/**
 * shared/core/text.ts — Text utilities for prompts, digests and display.
 */

/** Truncate a string with an ellipsis marker. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}\u2026`;
}

/** Render {{placeholders}} from a vars map; unresolved keys are listed. */
export function renderTemplate(template: string, vars: Readonly<Record<string, string>>): { readonly text: string; readonly missing: readonly string[] } {
  const missing = new Set<string>();
  const text = template.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    if (key in vars) return vars[key] ?? '';
    missing.add(key);
    return `{{${key}}}`;
  });
  return { text, missing: [...missing] };
}

/** List the placeholder keys used by a template. */
export function placeholdersOf(template: string): readonly string[] {
  const out = new Set<string>();
  template.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    out.add(key);
    return '';
  });
  return [...out];
}

/** Slugify: lowercase, dashes, alnum only. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/** A deterministic digest of arbitrary text for display (8 hex chars). */
export function textDigest(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Pad a number for fixed-width display. */
export function padNum(value: number, width: number): string {
  return value.toString().padStart(width, ' ');
}

/** Format sim-ms as a human duration. */
export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const seconds = Math.floor(ms / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
