/**
 * SelfImpulse — the skill registry: install, verify, run.
 *
 * The registry is the only door through which a skill enters the
 * system, and the door has one lock: an Ed25519 signature over the
 * canonical manifest that must verify BEFORE anything is stored.
 *
 * - **`install(markdown, signature, publicKeyPem)`** — parse the
 *   package, canonicalize the manifest, verify the signature
 *   (unsigned or bad signature → `SKILL_SIGNATURE_INVALID`, and the
 *   skill is never installed — there is no code path that stores an
 *   unverified package), then validate the manifest fields, require
 *   at least one parseable step, reject a same-name-same-version
 *   reinstall (CONFLICT), assign a stable `skl_` id (stable across
 *   version upgrades of the same skill), and persist one file per
 *   skill: `<dir>/<name>.skill.json` holding the manifest + body +
 *   version history.
 * - **Listing/lookup** — `list()` (current manifests, name order),
 *   `get(idOrName)` (manifest + body), `uninstall(idOrName)`.
 * - **Runs** — `runStart(skillId, runId)` opens a `SkillRun` with
 *   `stepsTotal` parsed from the body, `runProgress` advances
 *   `stepsDone`, `runEnd` settles the run (completed / failed /
 *   aborted). Settled runs are immutable (CONFLICT). Runs persist in
 *   `<dir>/runs.json`.
 * - **Self-healing load** — every per-skill file is validated on
 *   read; a corrupt file is quarantined by the storage layer and
 *   skipped — the registry boots with whatever is provably intact.
 *
 * Public surface: `SkillRegistry`, `StoredSkillVersion`,
 * `SkillPackage`, `SkillRunRecord`, `SKILL_FILE_SUFFIX`,
 * `skillFileName`.
 */

import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { newId } from '@shared/sovereign'
import { SelfImpulseError, isSelfImpulseError, zId, zIsoDate } from '../sovereign-support/contracts'
import type { SkillId, SkillManifest, SkillRun, SkillRunId } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'
import {
  canonicalManifestString,
  parseSkillMarkdown,
  parseSteps,
  validateManifestFields
} from './manifest'
import { keyFingerprint, verifyManifest } from './signing'

/** The per-skill file suffix. */
export const SKILL_FILE_SUFFIX = '.skill.json'

/** File name for a skill package (kebab-case names are filename-safe). */
export function skillFileName(name: string): string {
  return `${name}${SKILL_FILE_SUFFIX}`
}

/** One stored skill version: the wire manifest + the package body. */
export interface StoredSkillVersion extends SkillManifest {
  /** The full Markdown body below the frontmatter. */
  body: string
  /** Steps parsed from the body at install time. */
  stepsTotal: number
}

/** One skill file on disk: the current version + its history. */
export interface SkillFileDoc {
  /** '' only for the fallback (quarantined corrupt file) state. */
  name: string
  current: StoredSkillVersion | null
  history: StoredSkillVersion[]
}

/** The registry-facing view of one installed skill. */
export interface SkillPackage {
  manifest: SkillManifest
  body: string
  stepsTotal: number
}

/** A run record (the wire `SkillRun`). */
export type SkillRunRecord = SkillRun

const zRing = z.enum(['ring0', 'ring1', 'ring2', 'ring3'])

const zStoredSkillVersion = z.object({
  id: zId('skl'),
  name: z.string().min(1).max(120),
  version: z.string().min(1).max(32),
  title: z.string().min(1).max(200),
  purpose: z.string().min(1).max(1024),
  requiresTools: z.array(z.string().min(1).max(128)),
  rings: z.array(zRing).min(1),
  signature: z.string().min(1).max(128),
  signedBy: z.string().length(64),
  installedAt: zIsoDate,
  verified: z.boolean(),
  body: z.string().min(1),
  stepsTotal: z.number().int().positive()
})

const zSkillFileDoc = z.object({
  name: z.string(),
  current: zStoredSkillVersion.nullable(),
  history: z.array(zStoredSkillVersion)
})

const zSkillRunRecord = z.object({
  id: zId('skr'),
  skillId: zId('skl'),
  runId: zId('srun'),
  startedAt: zIsoDate,
  endedAt: zIsoDate.nullable(),
  status: z.enum(['running', 'completed', 'failed', 'aborted']),
  stepsDone: z.number().int().nonnegative(),
  stepsTotal: z.number().int().positive()
})

const zRunsDoc = z.object({ runs: z.array(zSkillRunRecord) })

function validateSkillFileDoc(raw: unknown): SkillFileDoc {
  const parsed = zSkillFileDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'skill file failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  if (parsed.data.name.length === 0 || parsed.data.current === null) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'skill file carries no skill')
  }
  return parsed.data
}

function validateRunsDoc(raw: unknown): { runs: SkillRunRecord[] } {
  const parsed = zRunsDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'skill runs document failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/** The fallback for a corrupt skill file: an empty, skippable doc. */
function emptySkillFileDoc(): SkillFileDoc {
  return { name: '', current: null, history: [] }
}

/**
 * The signed-skill registry over one directory.
 *
 * One instance per process; every public method awaits the shared
 * lazy initialization. Files:
 *
 * ```
 * <dir>/<name>.skill.json   one doc per skill (current + history)
 * <dir>/runs.json           every SkillRun ever recorded
 * ```
 */
export class SkillRegistry {
  private readonly dir: string
  private readonly now: () => number
  /** name → doc (the loaded, in-memory truth). */
  private readonly docs: Map<string, SkillFileDoc> = new Map()
  /** skillId → name (ids are stable across version upgrades). */
  private readonly nameOfId: Map<string, string> = new Map()
  /** name → the AtomicJsonFile for that skill. */
  private readonly files: Map<string, AtomicJsonFile<SkillFileDoc>> = new Map()
  private runs: SkillRunRecord[] = []
  private runsFile: AtomicJsonFile<{ runs: SkillRunRecord[] }> | null = null
  private ready: Promise<void> | null = null

  constructor(opts: { dir: string; now?: () => number }) {
    this.dir = opts.dir
    this.now = opts.now ?? (() => Date.now())
  }

  /** The registry directory. */
  get directory(): string {
    return this.dir
  }

  /** Load the registry: scan the skills dir, load every valid file. */
  async initialize(): Promise<void> {
    if (this.ready === null) {
      const loading = this.load()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    let entries: string[]
    try {
      entries = await readdir(this.dir)
    } catch {
      entries = []
    }
    this.docs.clear()
    this.nameOfId.clear()
    for (const entry of entries) {
      if (!entry.endsWith(SKILL_FILE_SUFFIX)) continue
      const name = entry.slice(0, -SKILL_FILE_SUFFIX.length)
      const file = this.fileFor(name)
      const doc = await file.read()
      // Corrupt files were quarantined by the storage layer and read
      // back as the empty fallback — skip them; the registry boots
      // with the provably intact packages.
      if (doc.name.length === 0 || doc.current === null) continue
      this.docs.set(doc.name, doc)
      this.nameOfId.set(doc.current.id, doc.name)
    }
    this.runs = (await this.runsFileFor().read()).runs
  }

  /**
   * Install a signed skill package.
   *
   * Order of operations is the security property: (1) parse the
   * package structure, (2) canonicalize the manifest, (3) VERIFY THE
   * SIGNATURE — an unsigned package or a bad signature throws
   * `SKILL_SIGNATURE_INVALID` and nothing is stored; (4) validate the
   * manifest fields, (5) require ≥ 1 parseable step in the body,
   * (6) reject a same name+version reinstall (CONFLICT), (7) persist
   * and index.
   *
   * Upgrades (same name, new version) are allowed: the previous
   * version moves into the file's history and the skill keeps its id.
   *
   * @returns the installed manifest (with signature, signer
   * fingerprint, install time and `verified: true`).
   */
  async install(markdown: string, signature: string, publicKeyPem: string): Promise<SkillManifest> {
    await this.initialize()
    if (typeof markdown !== 'string' || markdown.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'skill markdown must be a non-empty string')
    }
    if (typeof signature !== 'string' || signature.length === 0) {
      throw new SelfImpulseError(
        'SIGNATURE_INVALID',
        'SKILL_SIGNATURE_INVALID: an unsigned skill package can never be installed'
      )
    }
    if (typeof publicKeyPem !== 'string' || publicKeyPem.length === 0) {
      throw new SelfImpulseError(
        'SIGNATURE_INVALID',
        'SKILL_SIGNATURE_INVALID: a signing public key is required to install a skill'
      )
    }

    // (1) structure.
    let parsed
    try {
      parsed = parseSkillMarkdown(markdown)
    } catch (e) {
      if (isSelfImpulseError(e)) throw e
      throw new SelfImpulseError('INVALID_INPUT', `skill package failed to parse: ${String(e)}`)
    }
    const fields = parsed.fields

    // (2) canonical + (3) signature — the gate. Verified FIRST: a
    // skill whose signature does not verify is rejected before any
    // field validation or storage can happen.
    const canonical = canonicalManifestString(fields)
    if (!verifyManifest(canonical, signature, publicKeyPem)) {
      throw new SelfImpulseError(
        'SIGNATURE_INVALID',
        `SKILL_SIGNATURE_INVALID: the manifest signature does not verify for skill "${fields.name}"`
      )
    }

    // (4) field validation.
    const issues = validateManifestFields(fields)
    if (issues.length > 0) {
      throw new SelfImpulseError('INVALID_INPUT', `skill manifest is invalid: ${issues.join('; ')}`, {
        details: { issues }
      })
    }

    // (5) body steps — a playbook nobody can follow is not a skill.
    const steps = parseSteps(parsed.body)
    if (steps.length === 0) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `skill "${fields.name}" body contains no parseable task-list or ordered steps`
      )
    }

    // (6) version conflict.
    const existing = this.docs.get(fields.name)
    if (existing !== undefined && existing.current !== null) {
      if (existing.current.version === fields.version) {
        throw new SelfImpulseError(
          'CONFLICT',
          `skill "${fields.name}" version ${fields.version} is already installed`
        )
      }
      for (const past of existing.history) {
        if (past.version === fields.version) {
          throw new SelfImpulseError(
            'CONFLICT',
            `skill "${fields.name}" version ${fields.version} was installed before`
          )
        }
      }
    }

    // (7) persist.
    const fingerprint = keyFingerprint(publicKeyPem)
    const id = existing !== undefined && existing.current !== null ? existing.current.id : newId<SkillId>('skl')
    const stored: StoredSkillVersion = {
      id,
      name: fields.name,
      version: fields.version,
      title: fields.title,
      purpose: fields.purpose,
      requiresTools: [...fields.requiresTools],
      rings: fields.rings.map((r) => r as (typeof zRing)['options'][number]),
      signature,
      signedBy: fingerprint,
      installedAt: this.isoNow(),
      verified: true,
      body: parsed.body,
      stepsTotal: steps.length
    }
    const priorVersions: StoredSkillVersion[] =
      existing !== undefined && existing.current !== null
        ? [existing.current, ...existing.history]
        : [...(existing?.history ?? [])]
    const doc: SkillFileDoc = { name: fields.name, current: stored, history: priorVersions }
    const file = this.fileFor(fields.name)
    await file.write(doc)
    this.docs.set(fields.name, doc)
    this.nameOfId.set(id, fields.name)
    return this.toManifest(stored)
  }

  /** Every installed skill's current manifest, name order. */
  async list(): Promise<SkillManifest[]> {
    await this.initialize()
    const names = [...this.docs.keys()].sort()
    const out: SkillManifest[] = []
    for (const name of names) {
      const doc = this.docs.get(name)
      if (doc === undefined || doc.current === null) continue
      out.push(this.toManifest(doc.current))
    }
    return out
  }

  /** Whether a skill (by name or id) is installed. */
  async has(idOrName: string): Promise<boolean> {
    await this.initialize()
    return (await this.locate(idOrName)) !== null
  }

  /** One installed skill: manifest + body + step count. Null when absent. */
  async get(idOrName: string): Promise<SkillPackage | null> {
    await this.initialize()
    const doc = await this.locate(idOrName)
    if (doc === null || doc.current === null) return null
    return {
      manifest: this.toManifest(doc.current),
      body: doc.current.body,
      stepsTotal: doc.current.stepsTotal
    }
  }

  /** All stored versions of a skill (current first), audit view. */
  async versions(idOrName: string): Promise<StoredSkillVersion[]> {
    await this.initialize()
    const doc = await this.locate(idOrName)
    if (doc === null || doc.current === null) return []
    return [doc.current, ...doc.history].map((v) => ({ ...v, requiresTools: [...v.requiresTools], rings: [...v.rings] }))
  }

  /** Remove a skill (by name or id). Its file is deleted from disk. */
  async uninstall(idOrName: string): Promise<void> {
    await this.initialize()
    const doc = await this.locate(idOrName)
    if (doc === null || doc.current === null) {
      throw new SelfImpulseError('NOT_FOUND', `skill ${idOrName} is not installed`)
    }
    const name = doc.name
    await rm(join(this.dir, skillFileName(name)), { force: true })
    this.docs.delete(name)
    this.nameOfId.delete(doc.current.id)
    this.files.delete(name)
  }

  // -- runs ----------------------------------------------------------------

  /**
   * Open a run of an installed skill: `stepsTotal` comes from the
   * current body's parsed steps. The run starts `running` with
   * `stepsDone = 0`.
   */
  async runStart(skillId: string, runId: string): Promise<SkillRunRecord> {
    await this.initialize()
    const doc = await this.locate(skillId)
    if (doc === null || doc.current === null) {
      throw new SelfImpulseError('NOT_FOUND', `skill ${skillId} is not installed`)
    }
    if (typeof runId !== 'string' || runId.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'runId must be a non-empty string')
    }
    const run: SkillRunRecord = {
      id: newId<SkillRunId>('skr'),
      skillId: doc.current.id,
      runId: runId as SkillRun['runId'],
      startedAt: this.isoNow(),
      endedAt: null,
      status: 'running',
      stepsDone: 0,
      stepsTotal: doc.current.stepsTotal
    }
    this.runs.push(run)
    await this.persistRuns()
    return { ...run }
  }

  /**
   * Advance a running run to `stepsDone` completed steps. Bounds:
   * 0..stepsTotal (clamped up, rejected beyond). Settled runs throw
   * CONFLICT — history does not change.
   */
  async runProgress(skillRunId: string, stepsDone: number): Promise<SkillRunRecord> {
    await this.initialize()
    const run = this.runOf(skillRunId)
    if (run.status !== 'running') {
      throw new SelfImpulseError(
        'CONFLICT',
        `run ${skillRunId} is ${run.status} — progress is only reported for running runs`
      )
    }
    if (!Number.isInteger(stepsDone) || stepsDone < 0 || stepsDone > run.stepsTotal) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `stepsDone must be an integer within 0..${run.stepsTotal}`
      )
    }
    run.stepsDone = stepsDone
    await this.persistRuns()
    return { ...run }
  }

  /**
   * Settle a running run: `completed`, `failed` or `aborted`, with
   * the end timestamp. Settling twice throws CONFLICT.
   */
  async runEnd(skillRunId: string, status: 'completed' | 'failed' | 'aborted'): Promise<SkillRunRecord> {
    await this.initialize()
    const run = this.runOf(skillRunId)
    if (run.status !== 'running') {
      throw new SelfImpulseError(
        'CONFLICT',
        `run ${skillRunId} is already ${run.status} (ended ${run.endedAt})`
      )
    }
    run.status = status
    run.endedAt = this.isoNow()
    await this.persistRuns()
    return { ...run }
  }

  /** One run record by id, or null. */
  async run(skillRunId: string): Promise<SkillRunRecord | null> {
    await this.initialize()
    const run = this.runs.find((r) => r.id === skillRunId)
    return run === undefined ? null : { ...run }
  }

  /** Runs (optionally of one skill, by name or id), newest first. */
  async listRuns(skillId?: string): Promise<SkillRunRecord[]> {
    await this.initialize()
    let filtered = this.runs
    if (skillId !== undefined) {
      const doc = await this.locate(skillId)
      const id = doc !== null && doc.current !== null ? doc.current.id : null
      filtered = id === null ? [] : this.runs.filter((r) => r.skillId === id)
    }
    const sorted = [...filtered].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
    return sorted.map((r) => ({ ...r }))
  }

  /** Registry stats: installed skills, versions, runs by status. */
  async stats(): Promise<{
    skills: number
    versions: number
    runs: number
    runsByStatus: Record<SkillRunRecord['status'], number>
  }> {
    await this.initialize()
    let versions = 0
    for (const doc of this.docs.values()) {
      versions += 1 + doc.history.length
    }
    const runsByStatus: Record<SkillRunRecord['status'], number> = {
      running: 0,
      completed: 0,
      failed: 0,
      aborted: 0
    }
    for (const run of this.runs) runsByStatus[run.status] += 1
    return { skills: this.docs.size, versions, runs: this.runs.length, runsByStatus }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  /** Locate a skill doc by skill id or by name. */
  private async locate(idOrName: string): Promise<SkillFileDoc | null> {
    const byName = this.docs.get(idOrName)
    if (byName !== undefined) return byName
    const name = this.nameOfId.get(idOrName)
    if (name === undefined) return null
    return this.docs.get(name) ?? null
  }

  private runOf(skillRunId: string): SkillRunRecord {
    const run = this.runs.find((r) => r.id === skillRunId)
    if (run === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `skill run ${skillRunId} not found`)
    }
    return run
  }

  private toManifest(stored: StoredSkillVersion): SkillManifest {
    return {
      id: stored.id,
      name: stored.name,
      version: stored.version,
      title: stored.title,
      purpose: stored.purpose,
      requiresTools: [...stored.requiresTools],
      rings: [...stored.rings],
      signature: stored.signature,
      signedBy: stored.signedBy,
      installedAt: stored.installedAt,
      verified: stored.verified
    }
  }

  /** The AtomicJsonFile for one skill (created lazily, cached). */
  private fileFor(name: string): AtomicJsonFile<SkillFileDoc> {
    let file = this.files.get(name)
    if (file === undefined) {
      file = new AtomicJsonFile<SkillFileDoc>(
        join(this.dir, skillFileName(name)),
        validateSkillFileDoc,
        emptySkillFileDoc
      )
      this.files.set(name, file)
    }
    return file
  }

  /** The runs document (created lazily). */
  private runsFileFor(): AtomicJsonFile<{ runs: SkillRunRecord[] }> {
    if (this.runsFile === null) {
      this.runsFile = new AtomicJsonFile<{ runs: SkillRunRecord[] }>(
        join(this.dir, 'runs.json'),
        validateRunsDoc,
        () => ({ runs: [] })
      )
    }
    return this.runsFile
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  private async persistRuns(): Promise<void> {
    await this.runsFileFor().write({ runs: this.runs.map((r) => ({ ...r })) })
  }
}
