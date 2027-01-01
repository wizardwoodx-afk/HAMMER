/**
 * The write-side settings guard for IPC.
 *
 * The engine policy (`checkSettingsPatch`) is only real if the paths that
 * persist settings actually call it. This module is that seam: every IPC
 * handler that writes a settings patch runs the patch through the active
 * engine's hidden-setting policy *before* anything is stored, so a hidden
 * control is a server-side refusal, not just a missing button.
 */
import type { EngineId } from '@shared/engines'
import { checkSettingsPatchFor } from './policy'

/**
 * Refuse a settings patch the active engine hides. Thin and total: a patch
 * that is absent or not a plain object carries no settings and passes.
 */
export function assertSettingsWriteAllowed(
  engineId: EngineId,
  patch: Record<string, unknown> | undefined | null
): void {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return
  checkSettingsPatchFor(engineId, patch)
}
