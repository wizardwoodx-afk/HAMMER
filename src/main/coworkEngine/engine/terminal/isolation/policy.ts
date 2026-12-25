// terminal/isolation/policy.ts — policy normalization for staged profiles.

import type { IsolationPolicy } from './types';

/** Drop empty, traversal and whole-filesystem paths before they reach a profile. */
export function sanitizePaths(paths: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const value = raw.trim();
    if (value.length === 0 || value.includes('..')) continue;
    if (value === '/' || value === '\\' || /^[a-zA-Z]:\\?$/.test(value)) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** Clone a policy with overrides applied and paths sanitized. */
export function mergeIsolationPolicy(
  base: IsolationPolicy,
  overrides?: Partial<IsolationPolicy>
): IsolationPolicy {
  if (overrides === undefined) return base;
  return Object.freeze({
    network: overrides.network ?? base.network,
    writablePaths: sanitizePaths(overrides.writablePaths ?? base.writablePaths),
    readonlyPaths: sanitizePaths(overrides.readonlyPaths ?? base.readonlyPaths),
    allowDisplay: overrides.allowDisplay ?? base.allowDisplay,
  });
}

/** Escape a value for embedding in an XML element body. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
