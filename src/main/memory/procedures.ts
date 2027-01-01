/**
 * SelfImpulse — memory Layer 5: reusable procedures.
 *
 * A procedure is a named, versioned Markdown playbook — the skill-lite
 * between "we did this once" (a lesson) and "this ships as a signed
 * skill" (the skills subsystem). Layer 5 owns their lifecycle:
 *
 * - **Version history that never regresses.** `update` pushes the
 *   previous body into a per-procedure version array and bumps the
 *   version — every historical body stays retrievable, so "what did
 *   the procedure say when run #412 executed it" is answerable.
 * - **Real step parsing.** `parseProcedureSteps` extracts task-list
 *   steps (`- [ ]` / `- [x]`) and ordered steps (`1.` / `1)`) from
 *   Markdown bodies — the same grammar the skills subsystem uses for
 *   playbook bodies, implemented once here.
 * - **Deterministic next-version semantics.** `nextVersionFor(name)`
 *   is `max(existing versions) + 1`; a fresh name starts at 1.
 *   Version numbers are dense and monotonic per name.
 *
 * Persistence: one `AtomicJsonFile` document (`procedures.json` by
 * convention), zod-validated on read.
 *
 * Public surface: `ProcedureStore`, `ProcedureRecord`,
 * `ProcedureVersion`, `parseProcedureSteps`.
 */

import { z } from 'zod'
import { newId } from '@shared/sovereign'
import { SelfImpulseError, zId, zIsoDate } from '../sovereign-support/contracts'
import type { Procedure, ProcedureId } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'

/** One historical version of a procedure body. */
export interface ProcedureVersion {
  version: number
  body: string
  updatedAt: string
}

/** The internal procedure row: the wire `Procedure` plus history. */
export interface ProcedureRecord extends Procedure {
  history: ProcedureVersion[]
}

/** A parsed step from a Markdown body. */
export interface ProcedureStep {
  /** The step text (trimmed, non-empty). */
  text: string
  /** Which Markdown grammar produced it. */
  source: 'task' | 'ordered'
  /** Checked flag for task-list steps (`- [x]`); false otherwise. */
  checked: boolean
}

interface ProcedureDoc {
  procedures: ProcedureRecord[]
}

const zProcedureVersion = z.object({
  version: z.number().int().positive(),
  body: z.string().min(1),
  updatedAt: zIsoDate
})

const zProcedureRecord = z.object({
  id: zId('prd'),
  name: z.string().min(1).max(160),
  body: z.string().min(1),
  version: z.number().int().positive(),
  updatedAt: zIsoDate,
  history: z.array(zProcedureVersion)
})

const zProcedureDoc = z.object({ procedures: z.array(zProcedureRecord) })

function validateProcedureDoc(raw: unknown): ProcedureDoc {
  const parsed = zProcedureDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'procedure document failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/** Task-list step: up to 3 leading spaces, dash, bracket, space, text. */
const TASK_STEP_RE = /^ {0,3}- \[( |x|X)\] +(.+)$/

/** Ordered step: up to 3 leading spaces, digits, dot or paren, space, text. */
const ORDERED_STEP_RE = /^ {0,3}(\d+)[.)] +(.+)$/

/**
 * Parse the steps out of a Markdown body.
 *
 * Recognized step lines (leading whitespace up to 3 spaces allowed):
 *
 * - `- [ ] do the thing` — unchecked task step
 * - `- [x] do the thing` — checked task step
 * - `1. do the thing` / `1) do the thing` — ordered step
 *
 * Non-step lines (prose, headers, nested lists beyond 3 spaces) are
 * skipped. The parse is line-based and deterministic; step text is
 * trimmed and must be non-empty to count.
 */
export function parseProcedureSteps(markdown: string): ProcedureStep[] {
  if (typeof markdown !== 'string') return []
  const out: ProcedureStep[] = []
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    const task = TASK_STEP_RE.exec(line)
    if (task !== null) {
      const text = task[2].trim()
      if (text.length > 0) {
        out.push({ text, source: 'task', checked: task[1].toLowerCase() === 'x' })
      }
      continue
    }
    const ordered = ORDERED_STEP_RE.exec(line)
    if (ordered !== null) {
      const text = ordered[2].trim()
      if (text.length > 0) out.push({ text, source: 'ordered', checked: false })
    }
  }
  return out
}

/**
 * Layer 5 store: named, versioned Markdown procedures with full
 * version history and step parsing.
 */
export class ProcedureStore {
  private readonly file: AtomicJsonFile<ProcedureDoc>
  private readonly now: () => number
  private procedures: ProcedureRecord[] = []
  private readonly byId: Map<string, ProcedureRecord> = new Map()
  /** name (normalized) → record. */
  private readonly byName: Map<string, ProcedureRecord> = new Map()
  private ready: Promise<void> | null = null

  constructor(opts: { file: string; now?: () => number }) {
    this.file = new AtomicJsonFile<ProcedureDoc>(
      opts.file,
      validateProcedureDoc,
      () => ({ procedures: [] })
    )
    this.now = opts.now ?? (() => Date.now())
  }

  /** Load (or lazily create) the persisted procedures. */
  async initialize(): Promise<void> {
    if (this.ready === null) {
      const loading = this.load()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async load(): Promise<void> {
    const doc = await this.file.read()
    this.procedures = doc.procedures
    this.byId.clear()
    this.byName.clear()
    for (const proc of doc.procedures) {
      this.byId.set(proc.id, proc)
      this.byName.set(this.normalizeName(proc.name), proc)
    }
  }

  /**
   * Create a procedure (version 1). A procedure with the same
   * normalized name already existing throws CONFLICT — use `update`
   * to evolve it. The body must contain at least one parseable step:
   * a procedure nobody can follow is not a procedure.
   */
  async create(name: string, body: string): Promise<ProcedureRecord> {
    await this.initialize()
    const normalizedName = this.assertName(name)
    this.assertBody(body)
    if (parseProcedureSteps(body).length === 0) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'procedure body must contain at least one task-list or ordered step'
      )
    }
    if (this.byName.has(normalizedName)) {
      throw new SelfImpulseError(
        'CONFLICT',
        `procedure ${normalizedName} already exists — update it instead`
      )
    }
    const record: ProcedureRecord = {
      id: newId<ProcedureId>('prd'),
      name: this.displayName(name),
      body,
      version: 1,
      updatedAt: this.isoNow(),
      history: []
    }
    this.procedures.push(record)
    this.byId.set(record.id, record)
    this.byName.set(normalizedName, record)
    await this.persist()
    return this.clone(record)
  }

  /**
   * Update a procedure's body (by id or by name). The previous
   * version is pushed into history; `version` becomes
   * `nextVersionFor(name)` — max historical version + 1 — so versions
   * stay dense and monotonic even after interleaved updates. The new
   * body must contain at least one parseable step.
   */
  async update(idOrName: string, body: string): Promise<ProcedureRecord> {
    await this.initialize()
    const record = this.locate(idOrName)
    if (record === null) {
      throw new SelfImpulseError('NOT_FOUND', `procedure ${idOrName} not found`)
    }
    this.assertBody(body)
    if (parseProcedureSteps(body).length === 0) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'procedure body must contain at least one task-list or ordered step'
      )
    }
    if (record.body === body) return this.clone(record)
    record.history.push({ version: record.version, body: record.body, updatedAt: record.updatedAt })
    record.body = body
    record.version = this.nextVersionForInternal(record.name)
    record.updatedAt = this.isoNow()
    await this.persist()
    return this.clone(record)
  }

  /** Fetch a procedure by id or name (with full history). */
  async get(idOrName: string): Promise<ProcedureRecord | null> {
    await this.initialize()
    const record = this.locate(idOrName)
    return record === null ? null : this.clone(record)
  }

  /** The current view of a procedure (the wire `Procedure`). */
  async current(idOrName: string): Promise<Procedure | null> {
    await this.initialize()
    const record = this.locate(idOrName)
    if (record === null) return null
    return {
      id: record.id,
      name: record.name,
      body: record.body,
      version: record.version,
      updatedAt: record.updatedAt
    }
  }

  /** All procedures (current bodies), name order. */
  async list(): Promise<ProcedureRecord[]> {
    await this.initialize()
    const sorted = [...this.procedures].sort((a, b) => (a.name < b.name ? -1 : 1))
    return sorted.map((p) => this.clone(p))
  }

  /**
   * Next-version semantics: the next version number a `name` update
   * would take. For an unknown name that is 1; for a known name it is
   * one past the highest version in its recorded history or current
   * version — dense, monotonic, never reused.
   */
  async nextVersionFor(name: string): Promise<number> {
    await this.initialize()
    return this.nextVersionForInternal(name)
  }

  /** The parsed steps of a procedure's current body (by id or name). */
  async steps(idOrName: string): Promise<ProcedureStep[]> {
    await this.initialize()
    const record = this.locate(idOrName)
    if (record === null) return []
    return parseProcedureSteps(record.body)
  }

  /** Counts: procedures, total versions (current + history). */
  async stats(): Promise<{ procedures: number; versions: number }> {
    await this.initialize()
    let versions = 0
    for (const proc of this.procedures) {
      versions += 1 + proc.history.length
    }
    return { procedures: this.procedures.length, versions }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  private nextVersionForInternal(name: string): number {
    const record = this.byName.get(this.normalizeName(name))
    if (record === undefined) return 1
    let max = record.version
    for (const version of record.history) {
      if (version.version > max) max = version.version
    }
    return max + 1
  }

  private locate(idOrName: string): ProcedureRecord | null {
    const byId = this.byId.get(idOrName)
    if (byId !== undefined) return byId
    return this.byName.get(this.normalizeName(idOrName)) ?? null
  }

  private normalizeName(name: string): string {
    return name.replace(/\s+/g, ' ').trim().toLowerCase()
  }

  private displayName(name: string): string {
    return name.replace(/\s+/g, ' ').trim()
  }

  private assertName(name: string): string {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'procedure name must be a non-empty string')
    }
    const normalized = this.normalizeName(name)
    if (normalized.length > 160) {
      throw new SelfImpulseError('INVALID_INPUT', 'procedure name exceeds 160 characters')
    }
    return normalized
  }

  private assertBody(body: string): void {
    if (typeof body !== 'string' || body.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'procedure body must be a non-empty string')
    }
  }

  private clone(record: ProcedureRecord): ProcedureRecord {
    return {
      id: record.id,
      name: record.name,
      body: record.body,
      version: record.version,
      updatedAt: record.updatedAt,
      history: record.history.map((h) => ({ ...h }))
    }
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  private async persist(): Promise<void> {
    const doc: ProcedureDoc = {
      procedures: this.procedures.map((proc) => ({
        id: proc.id,
        name: proc.name,
        body: proc.body,
        version: proc.version,
        updatedAt: proc.updatedAt,
        history: proc.history.map((h) => ({ ...h }))
      }))
    }
    await this.file.write(doc)
  }
}
