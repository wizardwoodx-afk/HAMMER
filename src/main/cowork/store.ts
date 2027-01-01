import { join } from 'node:path'
import { z } from 'zod'
import { getPaths } from '../paths'
import { atomicWriteJson, readJsonTolerant, newId, nowIso } from '../util'
import type {
  CoworkCase,
  CoworkEvidence,
  CoworkMandate,
  CoworkOutcome,
  CoworkPassport,
  CoworkWorkflow
} from '@shared/cowork'

/**
 * The Work durable state.
 *
 * One file, one writer, one write chain: every mutation is serialized, the
 * file is written atomically, and a reader always sees a whole version of the
 * state. Nothing here is authoritative about permission — the authority layer
 * is — this only remembers what happened.
 */

const caseSchema = z.object({
  id: z.string(),
  mode: z.literal('co-work'),
  contextId: z.string(),
  ownerId: z.string(),
  goal: z.string(),
  constraints: z.array(z.string()),
  successCriteria: z.array(z.string()),
  state: z.string(),
  revision: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  dependsOn: z.array(z.string()).optional(),
  mandateId: z.string().optional(),
  processId: z.string().optional(),
  runId: z.string().optional(),
  note: z.string().optional()
})

const mandateSchema = z.object({
  id: z.string(),
  caseId: z.string(),
  ownerId: z.string(),
  purpose: z.string(),
  scope: z.array(z.string()),
  allowedOperations: z.array(z.string()),
  limits: z.object({ maxRuns: z.number(), maxTokens: z.number().optional(), maxCostUnits: z.number().optional() }),
  approvalRequired: z.boolean(),
  policyVersion: z.string(),
  issuedAt: z.string(),
  expiresAt: z.string(),
  revokedAt: z.string().optional(),
  revokedReason: z.string().optional()
})

const evidenceSchema = z.object({
  id: z.string(),
  caseId: z.string(),
  kind: z.enum(['artifact', 'read-back', 'approval', 'policy', 'log']),
  label: z.string(),
  reference: z.string(),
  source: z.string().optional(),
  criterionId: z.string().optional(),
  status: z.enum(['verified', 'inferred', 'unavailable', 'unknown']),
  createdAt: z.string(),
  fresh: z.boolean()
})

const outcomeSchema = z.object({
  schemaVersion: z.literal(1),
  taskId: z.string(),
  runId: z.string().optional(),
  status: z.enum(['verified', 'partial', 'failed', 'unknown', 'needs-human']),
  evidenceIds: z.array(z.string()),
  unresolved: z.array(z.string()),
  createdAt: z.string()
})

const workflowSchema = z.object({
  id: z.string(),
  name: z.string(),
  sourceId: z.string(),
  sourceVersion: z.string(),
  steps: z.array(z.any()),
  ambiguities: z.array(z.any()),
  compiledAt: z.string(),
  status: z.enum(['draft', 'review', 'active', 'retired'])
})

const passportSchema = z.object({
  id: z.string(),
  caseId: z.string(),
  goal: z.string(),
  criteria: z.array(z.any()),
  approvals: z.array(z.any()),
  identity: z.object({ principalId: z.string(), policyVersion: z.string() }),
  artifacts: z.array(z.any()),
  generatedAt: z.string(),
  unresolved: z.array(z.string()),
  audience: z.array(z.string()),
  redacted: z.boolean()
})

const storedSchema = z.object({
  version: z.literal(1),
  cases: z.array(caseSchema),
  mandates: z.array(mandateSchema),
  evidence: z.array(evidenceSchema),
  outcomes: z.array(outcomeSchema),
  workflows: z.array(workflowSchema),
  passports: z.array(passportSchema),
  outbox: z.array(z.any())
})

export interface CoworkOutboxEntry {
  id: string
  caseId: string
  kind: string
  payload: unknown
  createdAt: string
  dispatchedAt?: string
  receipt?: 'delivered' | 'failed' | 'skipped'
  attempts: number
  lastError?: string
  dedupKey: string
  /** Earliest time a failed entry may be retried (exponential backoff). */
  nextAttemptAt?: string
}

/**
 * A case write was based on a revision that is no longer the stored one:
 * another writer changed the case between the read and the write.
 */
export class CoworkConflictError extends Error {
  readonly code = 'CONFLICT'

  constructor(
    readonly caseId: string,
    readonly expectedRevision: number,
    readonly actualRevision: number
  ) {
    super(
      `Case "${caseId}" changed since it was read (expected revision ${expectedRevision}, found ${
        actualRevision < 0 ? 'none' : actualRevision
      }). Re-read it and try again.`
    )
    this.name = 'CoworkConflictError'
  }
}

interface StoredCowork {
  version: 1
  cases: CoworkCase[]
  mandates: CoworkMandate[]
  evidence: CoworkEvidence[]
  outcomes: CoworkOutcome[]
  workflows: CoworkWorkflow[]
  passports: CoworkPassport[]
  outbox: CoworkOutboxEntry[]
}

function emptyState(): StoredCowork {
  return {
    version: 1,
    cases: [],
    mandates: [],
    evidence: [],
    outcomes: [],
    workflows: [],
    passports: [],
    outbox: []
  }
}

export class CoworkStore {
  private readonly explicitFile?: string
  private state: StoredCowork | null = null
  private loading: Promise<StoredCowork> | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(file?: string) {
    this.explicitFile = file
  }

  /** The profile is resolved on first use, not at import time: a test that
   *  imports the module has no Electron profile yet, and asking for one there
   *  would fail the import rather than the operation. */
  private get file(): string {
    return this.explicitFile ?? join(getPaths().cowork, 'state.json')
  }

  private async ready(): Promise<StoredCowork> {
    if (this.state) return this.state
    if (!this.loading) {
      this.loading = readJsonTolerant<unknown>(this.file, null).then((raw) => {
        const parsed = storedSchema.safeParse(raw)
        /* A file we cannot read is not replaced with an empty one: the cases in
           it are real work, and losing them silently is worse than refusing to
           start. */
        if (!parsed.success) {
          if (raw) throw new Error('The Work store has an invalid or unsupported format.')
          return emptyState()
        }
        this.state = parsed.data as StoredCowork
        return this.state
      })
    }
    return this.loading
  }

  /** One writer at a time: mutations queue, so two cases never interleave. */
  private async mutate<T>(operation: (state: StoredCowork) => T | Promise<T>): Promise<T> {
    const run = this.writeChain.catch(() => undefined).then(async () => {
      const current = await this.ready()
      const next = structuredClone(current)
      const result = await operation(next)
      await atomicWriteJson(this.file, next)
      this.state = next
      return result
    })
    this.writeChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async read<T>(selector: (state: StoredCowork) => T): Promise<T> {
    const state = await this.ready()
    return selector(state)
  }

  async listCases(): Promise<CoworkCase[]> {
    return this.read((state) => [...state.cases].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
  }

  async getCase(id: string): Promise<CoworkCase | undefined> {
    return this.read((state) => state.cases.find((item) => item.id === id))
  }

  /**
   * Write a case.
   *
   * With `expectedRevision` the write is a compare-and-swap: it only applies
   * when the stored case is still at that revision, and throws
   * `CoworkConflictError` otherwise. Every update of an existing case goes
   * through the CAS form; the bare form is for inserts (a brand-new case) and
   * test seeds.
   */
  async putCase(next: CoworkCase, expectedRevision?: number): Promise<CoworkCase> {
    return this.mutate((state) => {
      const index = state.cases.findIndex((item) => item.id === next.id)
      if (expectedRevision !== undefined) {
        const stored = index >= 0 ? state.cases[index] : undefined
        if (!stored) throw new CoworkConflictError(next.id, expectedRevision, -1)
        if (stored.revision !== expectedRevision) {
          throw new CoworkConflictError(next.id, expectedRevision, stored.revision)
        }
      }
      if (index >= 0) state.cases[index] = next
      else state.cases.push(next)
      return next
    })
  }

  async listMandates(): Promise<CoworkMandate[]> {
    return this.read((state) => [...state.mandates])
  }

  async putMandate(mandate: CoworkMandate): Promise<CoworkMandate> {
    return this.mutate((state) => {
      const index = state.mandates.findIndex((item) => item.id === mandate.id)
      if (index >= 0) state.mandates[index] = mandate
      else state.mandates.push(mandate)
      return mandate
    })
  }

  async listEvidence(caseId?: string): Promise<CoworkEvidence[]> {
    return this.read((state) =>
      state.evidence.filter((item) => !caseId || item.caseId === caseId)
    )
  }

  async addEvidence(evidence: CoworkEvidence): Promise<CoworkEvidence> {
    return this.mutate((state) => {
      state.evidence.push(evidence)
      return evidence
    })
  }

  async listOutcomes(caseId?: string): Promise<CoworkOutcome[]> {
    return this.read((state) => state.outcomes.filter((item) => !caseId || item.taskId === caseId))
  }

  async putOutcome(outcome: CoworkOutcome): Promise<CoworkOutcome> {
    return this.mutate((state) => {
      const index = state.outcomes.findIndex((item) => item.taskId === outcome.taskId)
      if (index >= 0) state.outcomes[index] = outcome
      else state.outcomes.push(outcome)
      return outcome
    })
  }

  async listWorkflows(): Promise<CoworkWorkflow[]> {
    return this.read((state) => [...state.workflows])
  }

  async putWorkflow(workflow: CoworkWorkflow): Promise<CoworkWorkflow> {
    return this.mutate((state) => {
      const index = state.workflows.findIndex((item) => item.id === workflow.id)
      if (index >= 0) state.workflows[index] = workflow
      else state.workflows.push(workflow)
      return workflow
    })
  }

  async listPassports(): Promise<CoworkPassport[]> {
    return this.read((state) => [...state.passports])
  }

  async putPassport(passport: CoworkPassport): Promise<CoworkPassport> {
    return this.mutate((state) => {
      const index = state.passports.findIndex((item) => item.id === passport.id)
      if (index >= 0) state.passports[index] = passport
      else state.passports.push(passport)
      return passport
    })
  }

  async listOutbox(): Promise<CoworkOutboxEntry[]> {
    return this.read((state) => [...state.outbox])
  }

  async enqueue(entry: Omit<CoworkOutboxEntry, 'id' | 'createdAt' | 'attempts'>): Promise<CoworkOutboxEntry> {
    return this.mutate((state) => {
      /* The dedup key is the promise that a duplicate source event cannot
         cause a second dispatch. */
      const existing = state.outbox.find((item) => item.dedupKey === entry.dedupKey)
      if (existing) return existing
      const record: CoworkOutboxEntry = {
        ...entry,
        id: newId('cowork-outbox'),
        createdAt: nowIso(),
        attempts: 0
      }
      state.outbox.push(record)
      return record
    })
  }

  async markOutbox(id: string, patch: Partial<CoworkOutboxEntry>): Promise<void> {
    await this.mutate((state) => {
      const entry = state.outbox.find((item) => item.id === id)
      if (!entry) return
      Object.assign(entry, patch)
    })
  }
}

export const coworkStore = new CoworkStore()
