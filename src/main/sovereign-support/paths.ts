/**
 * SelfImpulse — the sovereign data root.
 *
 * One place decides where the sovereign plane keeps its state: a
 * `sovereign/` directory under the app profile root reported by
 * `getPaths()` (`../paths`). Every subsystem (durable journal, kernel ring
 * tables, memory layers, skill registry, fleet locks, launcher history,
 * HUD snapshots) resolves its store directory from here, so relocating the
 * profile relocates the whole plane.
 *
 * `SELFIMPULSE_DATA_DIR` (the same environment variable the profile
 * resolver honors) overrides the root; it is mapped onto the
 * `SELFIMPULSE_DATA_ROOT` convention the ported engine code was written
 * against, so both spellings keep working.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'

/** The environment variables that relocate the sovereign data root. */
export const SOVEREIGN_DATA_ENV = 'SELFIMPULSE_DATA_ROOT'
export const PROFILE_DATA_ENV = 'SELFIMPULSE_DATA_DIR'

/**
 * The sovereign data root: `<profile root>/sovereign`, or the environment
 * override when one is set. Creates the directory (idempotent) so callers
 * can start writing immediately.
 */
export function resolveSovereignRoot(): string {
  const override = process.env[SOVEREIGN_DATA_ENV] ?? process.env[PROFILE_DATA_ENV]
  const root =
    typeof override === 'string' && override.trim().length > 0
      ? join(override, 'sovereign')
      : join(getPaths().root, 'sovereign')
  mkdirSync(root, { recursive: true })
  return root
}

/** A named sub-store under the sovereign root (created on demand). */
export function sovereignStoreDir(name: string): string {
  const dir = join(resolveSovereignRoot(), name)
  mkdirSync(dir, { recursive: true })
  return dir
}
