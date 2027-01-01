/**
 * Engine migration: one-way upgrade of pre-engine data, with rollback.
 *
 * The old app had two *modes* (chat / cowork) and coworkers without an
 * `engineId`. This migration maps a mode onto an engine:
 *
 *   chat   → personal   (Home)
 *   cowork → work       (Work)
 *
 * A stored coworker that already carries an `engineId` keeps it untouched -
 * even an id this build does not know, because coercing it would silently
 * move the coworker's data boundary. One without the field inherits its
 * task's mode when that is known, else the personal default (the old chat
 * default). History is never touched: the migration only fills the engine
 * field, and it writes a timestamped backup of every file it changes
 * *before* changing it. Rollback restores those backups byte-for-byte and
 * removes the marker.
 *
 * Files are located by convention under one data root so the migration is
 * testable in isolation:
 *
 *   <root>/teammates/teammates.json          the coworker records
 *   <root>/engines/migration-marker.json      what ran, when, from where
 *   <root>/engines/backups/<stamp>/...        the pre-migration copies
 */
import { promises as fs } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { atomicWriteFile } from '../atomic'
import { engineForMode } from '@shared/engines'
import { withinCanonical } from './boundary'

/** The mode mapping lives in the engine registry; re-exported for older callers. */
export { engineForMode }

export interface MigrationMarker {
  version: 1
  /** When the migration ran (ISO). */
  ranAt: string
  /** The backup directory holding the pre-migration copies. */
  backupDir: string
  /** Files the migration changed, relative to the data root. */
  files: string[]
}

export interface MigrationResult {
  /** False when a marker already existed (the migration is idempotent). */
  ran: boolean
  marker: MigrationMarker | null
  /** Records whose engine field was filled in this run. */
  changed: number
}

const TEAMMATES_FILE = join('teammates', 'teammates.json')
const ENGINES_DIR = 'engines'
const MARKER_FILE = join(ENGINES_DIR, 'migration-marker.json')

interface StoredTeammate {
  id?: unknown
  engineId?: unknown
  [key: string]: unknown
}

interface StoredTeammatesFile {
  version?: unknown
  teammates?: unknown
  [key: string]: unknown
}

function stamp(): string {
  // Sortable, filename-safe, no colons (Windows).
  return new Date().toISOString().replace(/[:.]/g, '-')
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Copy one file into the backup dir, preserving its relative path. */
async function backupFile(root: string, backupDir: string, rel: string, bytes: string): Promise<void> {
  const target = join(backupDir, relative(root, join(root, rel)))
  await fs.mkdir(join(target, '..'), { recursive: true })
  await atomicWriteFile(target, bytes)
}

/**
 * Parse a marker read from disk. The marker is persisted state and may be
 * corrupt or tampered with, so every field rollback relies on is checked
 * before it is used as a path or iterated.
 */
function parseMigrationMarker(raw: string): MigrationMarker {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('Engine migration marker is not valid JSON.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Engine migration marker is not an object.')
  }
  const marker = value as Record<string, unknown>
  if (
    marker.version !== 1 ||
    typeof marker.ranAt !== 'string' ||
    typeof marker.backupDir !== 'string' ||
    !Array.isArray(marker.files) ||
    marker.files.some((file) => typeof file !== 'string')
  ) {
    throw new Error('Engine migration marker is not the expected shape.')
  }
  return {
    version: 1,
    ranAt: marker.ranAt,
    backupDir: marker.backupDir,
    files: marker.files as string[]
  }
}

/**
 * One path the marker names, confined to the data root. The marker is a file
 * on disk and can be tampered with: an unchecked entry used to let rollback
 * read an arbitrary file and write it into the data root.
 */
function confinedToRoot(rootAbs: string, value: string, what: string): string {
  const target = resolve(rootAbs, value)
  if (target === rootAbs || !withinCanonical(rootAbs, target)) {
    throw new Error(
      `Engine migration rollback: the marker names a ${what} ("${value}"), which is outside the data root; refusing to use it.`
    )
  }
  return target
}

/**
 * Run the migration. Idempotent: a second call after a successful run does
 * nothing and returns `ran: false`. The backup is written before the first
 * byte of real data changes.
 */
export async function migrateToEngines(root: string): Promise<MigrationResult> {
  const markerPath = join(root, MARKER_FILE)
  const existingMarker = await readOptional(markerPath)
  if (existingMarker !== null) {
    try {
      return { ran: false, marker: parseMigrationMarker(existingMarker), changed: 0 }
    } catch {
      /* A corrupt marker would otherwise block migration on every launch. Keep
       * it for inspection and run again: the run backs up current bytes first. */
      await fs.rename(markerPath, `${markerPath}.invalid-${stamp()}`)
    }
  }

  const teammatesAbs = join(root, TEAMMATES_FILE)
  const teammatesRaw = await readOptional(teammatesAbs)
  if (teammatesRaw === null) {
    // Nothing stored yet: write only the marker so a later run stays a no-op.
    const marker: MigrationMarker = { version: 1, ranAt: new Date().toISOString(), backupDir: '', files: [] }
    await fs.mkdir(join(root, ENGINES_DIR), { recursive: true })
    await atomicWriteFile(markerPath, JSON.stringify(marker, null, 2))
    return { ran: true, marker, changed: 0 }
  }

  let parsed: StoredTeammatesFile
  try {
    parsed = JSON.parse(teammatesRaw) as StoredTeammatesFile
  } catch {
    throw new Error('Engine migration: teammates.json is not valid JSON; nothing was changed.')
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.teammates)) {
    throw new Error('Engine migration: teammates.json is not the expected shape; nothing was changed.')
  }
  const entries = parsed.teammates as unknown[]
  entries.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(
        `Engine migration: teammates.json entry ${index} is not an object; nothing was changed.`
      )
    }
  })

  let changed = 0
  const teammates = (entries as StoredTeammate[]).map((entry) => {
    // Chosen once, at creation: a record that already carries an engine id is
    // never rewritten. This includes ids this build does not know - replacing
    // one would silently move the coworker to another data boundary.
    if (entry.engineId !== undefined && entry.engineId !== null) return entry
    changed += 1
    const mode = typeof entry.mode === 'string' ? entry.mode : undefined
    return { ...entry, engineId: engineForMode(mode) }
  })

  const backupDir = join(root, ENGINES_DIR, 'backups', stamp())
  await backupFile(root, backupDir, TEAMMATES_FILE, teammatesRaw)

  if (changed > 0) {
    await atomicWriteFile(teammatesAbs, JSON.stringify({ ...parsed, teammates }, null, 2))
  }

  const marker: MigrationMarker = {
    version: 1,
    ranAt: new Date().toISOString(),
    backupDir,
    files: [TEAMMATES_FILE]
  }
  await fs.mkdir(join(root, ENGINES_DIR), { recursive: true })
  await atomicWriteFile(markerPath, JSON.stringify(marker, null, 2))
  return { ran: true, marker, changed }
}

/**
 * Undo the migration: every backed-up file is restored byte-for-byte, and
 * the marker is removed so a future run may migrate again. Data written
 * after the migration to a restored file is overwritten by the backup -
 * the marker's timestamp is what a caller should show the user first.
 */
export async function rollbackEngineMigration(root: string): Promise<{ restored: string[] }> {
  const markerRaw = await readOptional(join(root, MARKER_FILE))
  if (markerRaw === null) return { restored: [] }
  const marker = parseMigrationMarker(markerRaw)
  const rootAbs = resolve(root)
  /* Both the files and the backup directory are marker-supplied: confining
   * only the restore targets would still let a marker read any file on disk
   * through `backupDir` and write it into the data root. */
  const backupRoot = marker.files.length > 0 ? confinedToRoot(rootAbs, marker.backupDir, 'backup directory') : ''
  const restored: string[] = []
  for (const rel of marker.files) {
    const target = confinedToRoot(rootAbs, rel, 'restore target')
    const backedUp = await readOptional(join(backupRoot, relative(rootAbs, target)))
    if (backedUp === null) continue
    await atomicWriteFile(target, backedUp)
    restored.push(rel)
  }
  await fs.rm(join(root, MARKER_FILE), { force: true })
  return { restored }
}
