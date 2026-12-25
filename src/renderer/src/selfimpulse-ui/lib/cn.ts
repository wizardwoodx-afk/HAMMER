/**
 * SelfImpulse — the `cn` class composer.
 *
 * Zero-dependency class composition: conditional classes, later wins
 * on conflict for the handful of prefixes we care about. Not a full
 * tailwind-merge — conflicts are avoided by convention (one variant
 * axis per component prop) rather than runtime parsing.
 */

type ClassValue = string | number | false | null | undefined

export function cn(...values: ClassValue[]): string {
  const out: string[] = []
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) {
      out.push(value)
    }
  }
  return out.join(' ')
}
