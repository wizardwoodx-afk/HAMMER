import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* ============================================================================
   OFFLINE TRIP (round twenty-six) — the provable "nothing leaves" switch.

   Atomic Agent et al. proved the demand: an Offline mode that refuses
   every non-localhost connection so privacy is enforced, not promised.
   Ours is user-facing and vault-aware in the UI; at the tool layer it
   refuses network tools (web fetch/search) with a plain explanation.
   Local models, files and shell keep working. Persisted in
   offline-mode.json; read fresh by tools on every call so the switch
   takes effect immediately, mid-run.
   ============================================================================ */

interface OfflineRecord {
  enabled: boolean
  updatedAt: string
}

function sidecarPath(rootDir: string): string {
  return join(rootDir, 'offline-mode.json')
}

export function readOffline(rootDir: string): OfflineRecord {
  try {
    const raw = readFileSync(sidecarPath(rootDir), 'utf8')
    const parsed = JSON.parse(raw) as Partial<OfflineRecord>
    return { enabled: parsed.enabled === true, updatedAt: String(parsed.updatedAt ?? '') }
  } catch {
    return { enabled: false, updatedAt: '' }
  }
}

export function isOffline(rootDir: string): boolean {
  return readOffline(rootDir).enabled
}

export function writeOffline(rootDir: string, enabled: boolean): OfflineRecord {
  const record: OfflineRecord = { enabled, updatedAt: new Date().toISOString() }
  mkdirSync(rootDir, { recursive: true })
  writeFileSync(sidecarPath(rootDir), JSON.stringify(record, null, 2), 'utf8')
  return record
}

/** The plain-words refusal network tools return while Offline Trip is on. */
export const OFFLINE_REFUSAL =
  'Offline Trip is on: network tools are refused on this device. Turn it off in Settings → General, or ask for work that needs no connection.'
