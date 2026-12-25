/**
 * Skill-name utilities: deterministic slug normalization, collision-resolving
 * name assignment and reverse lookup keys. Used by the SAGE Save policy (a
 * generated candidate name may collide with an existing skill) and by the
 * markdown exporter for stable skill.md filenames.
 */
import { tokenize } from '../utils.js';

/** Normalize a free-text skill title into the schema's slug form
 *  (`^[a-z0-9][a-z0-9-]*$`, ≤80 chars). */
export function slugifyName(title: string, maxLen = 80): string {
  const words = tokenize(title.replace(/[_/]+/g, ' '));
  let slug = words.join('-').slice(0, maxLen);
  // Trim to a word boundary and strip trailing dashes/digits-only edge cases.
  slug = slug.replace(/-+$/, '').replace(/^[^a-z0-9]+/, '');
  if (slug.length === 0) slug = 'unnamed-skill';
  if (/^[^a-z0-9]/.test(slug)) slug = `skill-${slug}`;
  return slug.slice(0, maxLen).replace(/-+$/, '') || 'unnamed-skill';
}

/**
 * Assign a unique name: returns the slug when free, otherwise appends a
 * numeric suffix (-2, -3, …) until unused. `existing` may be a set or a
 * predicate (e.g. backed by a registry byName lookup).
 */
export function assignUniqueName(
  desired: string,
  existing: Set<string> | ((name: string) => boolean),
): string {
  const taken = (n: string): boolean =>
    existing instanceof Set ? existing.has(n) : existing(n);
  const base = slugifyName(desired);
  if (!taken(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base.slice(0, 78)}-${i}`;
    if (!taken(candidate)) return candidate;
  }
  // Practically unreachable; fall back to a content-agnostic unique name.
  return `${base.slice(0, 70)}-${Date.now().toString(36)}`;
}

/** Stable markdown filename for a skill (skill.md export convention). */
export function skillFileName(name: string, version: number): string {
  return `${slugifyName(name)}-v${version}.md`;
}

/** Reverse-lookup key for name indices (normalized, collision-free). */
export function nameKey(name: string): string {
  return slugifyName(name);
}
