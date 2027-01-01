/**
 * The kill switch's external anchor.
 *
 * THE PROBLEM THIS SOLVES. The kill switch is persisted in the profile, and the
 * profile is the thing an operator can delete: portable mode keeps it in `data/`
 * beside the executable, so "delete the data folder" is one `rm -rf` away from a
 * kill switch that reports disengaged. An emergency control whose off-switch is
 * deleting a directory is not an emergency control.
 *
 * THE RULE. While the switch is engaged, an anchor is written OUTSIDE the
 * portable profile, in the OS per-user application data directory (which on
 * Windows is `%APPDATA%`, on macOS `~/Library/Application Support`). That
 * directory is not on the USB stick, is not in the repo, and is not removed by
 * deleting the profile. When the profile's own copy is missing or unreadable, the
 * anchor is what keeps the switch engaged.
 *
 * WHY IT IS ONE-WAY. The anchor is a tombstone: once written it is only ever
 * cleared by an explicit release that can reach the same directory. There is no
 * "the profile is gone, so start fresh" path — a missing profile with an anchor
 * present boots ENGAGED, which is the only safe answer to "did someone delete
 * this?".
 *
 * FAIL-CLOSED, NOT FAIL-QUIET. The anchor is written on engage and never skipped:
 * if the OS app-data directory cannot be written, the engage throws rather than
 * reporting an engagement that would not survive the profile being deleted. The
 * keychain is used to seal the payload when available and is not required — see
 * `seal` for why a missing keychain must not mean a missing anchor.
 */
import { promises as fs, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile, atomicWriteFileSync } from '../atomic'

const ANCHOR_DIR = 'SelfImpulse'
const ANCHOR_FILE = 'kill-switch.anchor.json'

interface AnchorPayload {
  engaged: true
  reason: string
  at: string
  by: string
}

interface KeychainStorage {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

/* Resolved lazily, and typed loosely on purpose. This module is imported through
 * `nomos/index.ts` by a large share of the main process, and several test files
 * mock `electron` with only the exports they themselves use. A module-scope
 * `import { safeStorage } from 'electron'` would make those mocks fail at import
 * time — which is exactly what happened when this was first written. Resolving on
 * first use means a test that never touches the anchor never needs the keychain,
 * and the "keychain unavailable" refusal below stays reachable in the cases that
 * do. */
function keychain(): KeychainStorage | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as {
      safeStorage?: KeychainStorage
    }
    return electron.safeStorage ?? undefined
  } catch {
    return undefined
  }
}

/**
 * The anchor directory, outside the portable profile.
 *
 * Uses Electron's `app.getPath('appData')` — the per-user, per-OS location —
 * rather than anything derived from the executable path, precisely so that
 * moving or deleting the install folder cannot move or delete the anchor.
 */
function anchorFile(): string {
  /* A test seam. Pointing the anchor at a temp dir lets the "operator deletes the
     profile" case be exercised without touching the real OS app-data directory.
     Production never sets this. */
  if (anchorOverride) return anchorOverride
  /* `app` is imported lazily: this module is also loaded by tests that have no
     Electron app, and the anchor must be skippable there rather than fatal. */
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { app } = require('electron') as typeof import('electron')
  return join(app.getPath('appData'), ANCHOR_DIR, ANCHOR_FILE)
}

let anchorOverride: string | null = null

/** Redirect the anchor to an explicit file. Test seam; returns a restore fn. */
export function useKillSwitchAnchorFile(file: string | null): () => void {
  const previous = anchorOverride
  anchorOverride = file
  return () => {
    anchorOverride = previous
  }
}

function seal(plain: string): string {
  const storage = keychain()
  /* No keychain: store the payload in the clear rather than refuse to anchor.
   *
   * The anchor lives in the OS per-user app-data directory, which is already
   * ACL'd to this user — it is not a secret in the way a signing key is, and its
   * contents (engaged, reason, time, actor) are the same facts the profile's own
   * kill-switch files record in plain JSON. Refusing to anchor because the
   * keychain is unavailable would leave the switch unanchored, which is the less
   * safe outcome: the whole point of the anchor is that deleting the profile
   * cannot stand the switch down. */
  if (!storage?.isEncryptionAvailable()) return `plain:${plain}`
  return `enc:${storage.encryptString(plain).toString('base64')}`
}

function open(sealed: unknown): AnchorPayload | null {
  if (typeof sealed !== 'string') return null
  try {
    const json =
      sealed.startsWith('enc:')
        ? keychain()?.decryptString(Buffer.from(sealed.slice(4), 'base64'))
        : sealed.startsWith('plain:')
          ? sealed.slice('plain:'.length)
          : null
    if (json === null || json === undefined) return null
    const parsed = JSON.parse(json) as AnchorPayload
    return parsed?.engaged === true ? parsed : null
  } catch {
    return null
  }
}

/**
 * Record that the switch is engaged, outside the profile.
 *
 * Throws if the anchor cannot be written — the caller (`engageKill`) must not
 * report success for an engagement that would not survive the profile being
 * deleted.
 */
export async function writeKillSwitchAnchor(
  reason: string,
  by: string,
  at: string
): Promise<void> {
  const file = anchorFile()
  const payload: AnchorPayload = { engaged: true, reason, at, by }
  /* Atomic: a half-written anchor is indistinguishable from a corrupt one, and
   * the reader treats "present but unreadable" as engaged. Writing through a
   * temp + rename means the worst case is the previous anchor, not a torn one. */
  await atomicWriteFile(file, JSON.stringify({ payload: seal(JSON.stringify(payload)) }), {
    mode: 0o600
  })
}

/**
 * Remove the anchor. Only called on an explicit release.
 *
 * A failure to delete is swallowed: the profile's own state is the authority for
 * a normal release, and refusing to release because a stale anchor file would not
 * delete would strand the operator in a disengaged-looking but actually-engaged
 * state. The profile state is written first by the caller.
 */
export async function clearKillSwitchAnchor(): Promise<void> {
  try {
    await fs.rm(anchorFile(), { force: true })
  } catch {
    /* best effort */
  }
}

/**
 * Is an anchor present and readable?
 *
 * Returns `true` only for a positively-read engagement. An unreadable or corrupt
 * anchor returns `true` as well: a file that exists but cannot be parsed is
 * evidence that an engagement happened and its record was damaged, which is not
 * a reason to boot disengaged.
 */
export async function readKillSwitchAnchor(): Promise<{
  present: boolean
  payload: AnchorPayload | null
}> {
  let raw: string
  try {
    raw = await fs.readFile(anchorFile(), 'utf8')
  } catch {
    return { present: false, payload: null }
  }
  try {
    const parsed = JSON.parse(raw) as { payload?: unknown }
    const payload = open(parsed.payload)
    /* Present but unreadable is still "engaged": we cannot prove it was released. */
    return { present: true, payload: payload ?? null }
  } catch {
    return { present: true, payload: null }
  }
}

/* ── Synchronous variants ──────────────────────────────────────────────────────
 *
 * `KillSwitchStore.load()` and `.save()` are synchronous by contract, and the gate
 * constructs its kill switch at startup. These are the same operations against
 * `node:fs` sync calls, used by the production store. The async forms stay for
 * callers that can await (and for tests).
 */
function anchorFileSafe(): string | null {
  try {
    return anchorFile()
  } catch {
    /* No Electron app (tests, probes): there is no OS app-data dir to anchor to,
       and the profile's own copies remain the only record. */
    return null
  }
}

export function writeKillSwitchAnchorSync(reason: string, by: string, at: string): void {
  const file = anchorFileSafe()
  if (!file) return
  const payload: AnchorPayload = { engaged: true, reason, at, by }
  atomicWriteFileSync(file, JSON.stringify({ payload: seal(JSON.stringify(payload)) }), {
    mode: 0o600
  })
}

export function clearKillSwitchAnchorSync(): void {
  const file = anchorFileSafe()
  if (!file) return
  try {
    rmSync(file, { force: true })
  } catch {
    /* best effort */
  }
}

/**
 * The anchor as a `KillSwitchState`, or `null` when there is none.
 *
 * Present-but-unreadable yields an engaged state: we cannot prove a release
 * happened, so the safe answer is to stay engaged and say why.
 */
export function readKillSwitchAnchorSync(): {
  engaged: boolean
  reason: string | null
  at: string | null
  by: string | null
} | null {
  const file = anchorFileSafe()
  if (!file || !existsSync(file)) return null
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return {
      engaged: true,
      reason: 'External kill-switch anchor is unreadable; engaged until cleared.',
      at: new Date().toISOString(),
      by: 'system:fail-safe'
    }
  }
  try {
    const parsed = JSON.parse(raw) as { payload?: unknown }
    const payload = open(parsed.payload)
    if (payload) {
      return { engaged: true, reason: payload.reason, at: payload.at, by: payload.by }
    }
  } catch {
    /* fall through to the unreadable answer */
  }
  return {
    engaged: true,
    reason: 'External kill-switch anchor is corrupt; engaged until cleared.',
    at: new Date().toISOString(),
    by: 'system:fail-safe'
  }
}