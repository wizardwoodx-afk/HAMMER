/**
 * Product activation of the merged Work path utilities.
 * Used by folder-grant checks: pure, dependency-free, cross-platform.
 */
import {
  isWithin as engineIsWithin,
  normalizePath as engineNormalizePath
} from './selfimpulse/lib/paths'

/** Normalize Windows/POSIX spellings into the engine's portable form. */
export function normalizePath(input: string): string {
  return engineNormalizePath(typeof input === 'string' ? input : '')
}

/** True when `child` is `parent` or lies inside it. */
export function isWithin(parent: string, child: string): boolean {
  return engineIsWithin(normalizePath(parent), normalizePath(child))
}
