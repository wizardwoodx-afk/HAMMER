/**
 * Durable home of the memory engine: one JSON file per vault under the app
 * data root (`memory-engine/<vault>.json`), written atomically. A corrupt
 * file quarantines to `.corrupt-<ts>` and that vault starts empty rather
 * than trusting half-written state — the same law every other durable
 * store in this app keeps. Vaults never share a file, so isolation is
 * physical, not a filter someone could forget to apply.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { atomicWriteJson } from '../../util'
import type {
  FactRevision,
  ImprovementEvent,
  MemoryBankId,
  MemoryFact,
  MemoryObservation,
  MemoryVaultId,
  MentalModel
} from './types'
import { MEMORY_BANKS } from './types'

export interface VaultState {
  facts: MemoryFact[]
  observations: MemoryObservation[]
  mentalModels: MentalModel[]
  improvements: ImprovementEvent[]
  /** Append-only fact edit journal; purged per fact on forget, per bank on wipe. */
  factRevisions: FactRevision[]
  /** Per-bank monotonic version; mental models go stale when it moves. */
  bankVersions: Record<MemoryBankId, number>
}

export function emptyVaultState(): VaultState {
  return {
    facts: [],
    observations: [],
    mentalModels: [],
    improvements: [],
    factRevisions: [],
    bankVersions: { personal: 0, workspace: 0, agent: 0, organizational: 0 }
  }
}

function reviveImprovement(row: unknown): ImprovementEvent | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<ImprovementEvent>
  if (typeof r.id !== 'string' || !r.id || typeof r.detail !== 'string') return null
  if (!isBank(r.bank)) return null
  const kinds = ['retained', 'reinforced', 'corrected', 'directive-promoted', 'model-refreshed', 'forgotten']
  return {
    id: r.id,
    kind: typeof r.kind === 'string' && kinds.includes(r.kind) ? (r.kind as ImprovementEvent['kind']) : 'retained',
    bank: r.bank,
    factId: typeof r.factId === 'string' ? r.factId : undefined,
    detail: r.detail.slice(0, 500),
    at: typeof r.at === 'string' ? r.at : new Date(0).toISOString()
  }
}

function reviveFactRevision(row: unknown): FactRevision | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<FactRevision>
  if (typeof r.id !== 'string' || !r.id || typeof r.factId !== 'string' || !r.factId) return null
  if (typeof r.previousText !== 'string' || !r.previousText.trim()) return null
  if (!isBank(r.bank)) return null
  const reason = r.reason === 'corrected' || r.reason === 'superseded' ? r.reason : 'edited'
  return {
    id: r.id,
    factId: r.factId,
    bank: r.bank,
    previousText: r.previousText.slice(0, 2000),
    reason,
    at: typeof r.at === 'string' ? r.at : new Date(0).toISOString()
  }
}

function isBank(value: unknown): value is MemoryBankId {
  return typeof value === 'string' && (MEMORY_BANKS as readonly string[]).includes(value)
}

function reviveFact(row: unknown): MemoryFact | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<MemoryFact>
  if (typeof r.id !== 'string' || !r.id || typeof r.text !== 'string' || !r.text.trim()) return null
  if (!isBank(r.bank)) return null
  const type = r.type === 'experience' || r.type === 'opinion' ? r.type : 'world'
  return {
    id: r.id,
    bank: r.bank,
    vault: r.vault === 'work' ? 'work' : 'personal',
    type,
    text: r.text.slice(0, 2000),
    quote: typeof r.quote === 'string' ? r.quote.slice(0, 2000) : r.text.slice(0, 2000),
    entities: Array.isArray(r.entities) ? r.entities.filter((e): e is string => typeof e === 'string').slice(0, 12) : [],
    tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string').slice(0, 12) : [],
    confidence: typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? Math.min(1, Math.max(0, r.confidence)) : undefined,
    sourceKind:
      r.sourceKind === 'task-outcome' || r.sourceKind === 'tool' || r.sourceKind === 'manual' ||
      r.sourceKind === 'reflection' || r.sourceKind === 'import'
        ? r.sourceKind
        : 'user-message',
    sourceRef: typeof r.sourceRef === 'string' ? r.sourceRef : undefined,
    occurredAt: typeof r.occurredAt === 'string' ? r.occurredAt : undefined,
    mentionedAt: typeof r.mentionedAt === 'string' ? r.mentionedAt : new Date(0).toISOString(),
    accessCount: typeof r.accessCount === 'number' && r.accessCount > 0 ? Math.floor(r.accessCount) : 0,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(0).toISOString(),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date(0).toISOString()
  }
}

function reviveObservation(row: unknown): MemoryObservation | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<MemoryObservation>
  if (typeof r.id !== 'string' || !r.id || typeof r.text !== 'string' || !r.text.trim()) return null
  if (!isBank(r.bank)) return null
  const evidenceIds = Array.isArray(r.evidenceIds) ? r.evidenceIds.filter((e): e is string => typeof e === 'string') : []
  return {
    id: r.id,
    bank: r.bank,
    vault: r.vault === 'work' ? 'work' : 'personal',
    text: r.text.slice(0, 2000),
    subjects: Array.isArray(r.subjects) ? r.subjects.filter((s): s is string => typeof s === 'string').slice(0, 12) : [],
    evidenceIds,
    evidenceQuotes: Array.isArray(r.evidenceQuotes) ? r.evidenceQuotes.filter((q): q is string => typeof q === 'string').slice(0, 50) : [],
    proofCount: typeof r.proofCount === 'number' && r.proofCount > 0 ? Math.floor(r.proofCount) : evidenceIds.length,
    history: Array.isArray(r.history)
      ? r.history.filter((h): h is { at: string; note: string } =>
          !!h && typeof h === 'object' && typeof (h as { at?: unknown }).at === 'string' && typeof (h as { note?: unknown }).note === 'string')
      : [],
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(0).toISOString(),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date(0).toISOString()
  }
}

function reviveMentalModel(row: unknown): MentalModel | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<MentalModel>
  if (typeof r.id !== 'string' || !r.id || typeof r.question !== 'string' || !r.question.trim()) return null
  if (!isBank(r.bank)) return null
  return {
    id: r.id,
    bank: r.bank,
    vault: r.vault === 'work' ? 'work' : 'personal',
    question: r.question.slice(0, 500),
    answer: typeof r.answer === 'string' ? r.answer.slice(0, 8000) : '',
    evidenceIds: Array.isArray(r.evidenceIds) ? r.evidenceIds.filter((e): e is string => typeof e === 'string') : [],
    bankVersion: typeof r.bankVersion === 'number' && r.bankVersion > 0 ? Math.floor(r.bankVersion) : 0,
    builtAt: typeof r.builtAt === 'string' ? r.builtAt : new Date(0).toISOString(),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date(0).toISOString()
  }
}

export class MemoryEngineStore {
  private cache = new Map<MemoryVaultId, VaultState>()
  private loadPromises = new Map<MemoryVaultId, Promise<VaultState>>()

  constructor(private readonly dir: () => string = () => join(getPaths().root, 'memory-engine')) {}

  private file(vault: MemoryVaultId): string {
    return join(this.dir(), `${vault}.json`)
  }

  async ensureLoaded(vault: MemoryVaultId): Promise<VaultState> {
    const cached = this.cache.get(vault)
    if (cached) return cached
    let pending = this.loadPromises.get(vault)
    if (!pending) {
      pending = this.load(vault).finally(() => this.loadPromises.delete(vault))
      this.loadPromises.set(vault, pending)
    }
    return pending
  }

  /** Synchronous cache read for the governed hot paths; kicks the load. */
  peek(vault: MemoryVaultId): VaultState {
    const cached = this.cache.get(vault)
    if (cached) return cached
    void this.ensureLoaded(vault).catch((error: unknown) => {
      console.warn(
        `[memory-engine] could not load the ${vault} vault:`,
        error instanceof Error ? error.message : String(error)
      )
    })
    return emptyVaultState()
  }

  private async load(vault: MemoryVaultId): Promise<VaultState> {
    const file = this.file(vault)
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const fresh = emptyVaultState()
        this.cache.set(vault, fresh)
        return fresh
      }
      throw error
    }
    try {
      const parsed = JSON.parse(raw) as Partial<{ facts: unknown; observations: unknown; mentalModels: unknown; improvements: unknown; factRevisions: unknown; bankVersions: unknown }>
      const state = emptyVaultState()
      if (Array.isArray(parsed.facts)) {
        state.facts = parsed.facts.map(reviveFact).filter((f): f is MemoryFact => f !== null)
      }
      if (Array.isArray(parsed.observations)) {
        state.observations = parsed.observations.map(reviveObservation).filter((o): o is MemoryObservation => o !== null)
      }
      if (Array.isArray(parsed.mentalModels)) {
        state.mentalModels = parsed.mentalModels.map(reviveMentalModel).filter((m): m is MentalModel => m !== null)
      }
      if (Array.isArray(parsed.improvements)) {
        state.improvements = parsed.improvements
          .map(reviveImprovement)
          .filter((e): e is ImprovementEvent => e !== null)
          .slice(-500)
      }
      if (Array.isArray(parsed.factRevisions)) {
        state.factRevisions = parsed.factRevisions
          .map(reviveFactRevision)
          .filter((r): r is FactRevision => r !== null)
          .slice(-1000)
      }
      if (parsed.bankVersions && typeof parsed.bankVersions === 'object') {
        for (const bank of MEMORY_BANKS) {
          const v = (parsed.bankVersions as Record<string, unknown>)[bank]
          if (typeof v === 'number' && v > 0) state.bankVersions[bank] = Math.floor(v)
        }
      }
      this.cache.set(vault, state)
      return state
    } catch {
      const quarantined = `${file}.corrupt-${Date.now()}`
      await fs.rename(file, quarantined).catch(() => undefined)
      const fresh = emptyVaultState()
      this.cache.set(vault, fresh)
      return fresh
    }
  }

  async save(vault: MemoryVaultId): Promise<void> {
    const state = this.cache.get(vault)
    if (!state) return
    await atomicWriteJson(this.file(vault), state)
  }
}
