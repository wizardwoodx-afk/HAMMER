// Local contracts for the privacy subsystem.
//
// Persistence is expressed as injected ports: nothing in this directory imports
// a database client. The bundled in-memory binding gives tests and local
// composition a complete store without external setup.

import { err, ok } from '../shared/result'
import { domainError, Errors, isDomainError } from '../shared/wireErrors'

import type { Result as SharedResult } from '../shared/result'
import type { DomainError, ErrorCode } from '../shared/wireErrors'

export { err, ok }
export { domainError, Errors, isDomainError }
export type { Err, Ok } from '../shared/result'
export type { DomainError, ErrorCode }

/** Result envelope whose error channel defaults to DomainError. */
export type Result<T, E = DomainError> = SharedResult<T, E>

/**
 * Run fn and capture a throw on the Err channel. A thrown DomainError keeps its
 * code; any other throw is wrapped as INTERNAL so callers always branch on a
 * wire-safe shape.
 */
export async function attempt<T>(fn: () => Promise<T> | T): Promise<Result<T, DomainError>> {
  try {
    return ok(await fn())
  } catch (thrown) {
    if (isDomainError(thrown)) return err(thrown)
    return err(Errors.internal(thrown instanceof Error ? thrown.message : String(thrown)))
  }
}

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

export interface Clock {
  now(): number
}

export const systemClock: Clock = { now: () => Date.now() }

// ---------------------------------------------------------------------------
// Persisted row shapes
// ---------------------------------------------------------------------------

export interface ConsentGrantRow {
  id: string
  principal: string
  purpose: string
  scope: string
  grantedKindsJson: string
  status: string
  grantedAt: Date
  revokedAt: Date | null
  expiresAt: Date | null
  note: string
}

export interface NewConsentGrant {
  principal: string
  purpose: string
  scope: string
  grantedKindsJson: string
  status: string
  expiresAt: Date | null
  note: string
}

export interface ConsentGrantPatch {
  status?: string
  revokedAt?: Date | null
  note?: string
}

export interface PolicyRow {
  id: string
  name: string
  description: string
  effect: string
  principal: string
  resourcePattern: string
  actionPattern: string
  entityKindsJson: string
  conditionsJson: string
  priority: number
  isEnabled: boolean
  createdAt: number
}

export interface NewPolicy {
  name: string
  description: string
  effect: string
  principal: string
  resourcePattern: string
  actionPattern: string
  entityKindsJson: string
  conditionsJson: string
  priority: number
  isEnabled?: boolean
}

export type PolicyPatch = Partial<
  Pick<
    PolicyRow,
    | 'name'
    | 'description'
    | 'effect'
    | 'principal'
    | 'resourcePattern'
    | 'actionPattern'
    | 'entityKindsJson'
    | 'conditionsJson'
    | 'priority'
    | 'isEnabled'
  >
>

export interface RetentionPolicyRow {
  id: string
  subject: string
  days: number
  hardDelete: boolean
  description: string
  isEnabled: boolean
  lastSweepAt: Date | null
}

export interface NewRetentionPolicy {
  subject: string
  days: number
  hardDelete: boolean
  description: string
  isEnabled: boolean
}

export type RetentionPolicyPatch = Partial<
  Pick<RetentionPolicyRow, 'days' | 'hardDelete' | 'description' | 'isEnabled'>
>

/** One row in a subject's data table (the shape the retention sweep prunes). */
export interface RetentionDataRow {
  id: string
  subject: string
  createdAt: Date
  retentionClass?: string
  status?: string
  subjectRef?: string
  content?: string
  keywordsJson?: string
}

export interface NewScanLedgerEntry {
  subject: string
  subjectRef: string
  findingsJson: string
  redactionApplied: boolean
  riskTier: number
}

export interface ScanLedgerRow extends NewScanLedgerEntry {
  id: string
  createdAt: Date
}

export interface ComposioConnectionRow {
  id: string
  connectionMetaJson: string
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export interface ConsentGrantRepo {
  create(data: NewConsentGrant): Promise<ConsentGrantRow>
  findById(id: string): Promise<ConsentGrantRow | null>
  /** Grants for one principal (or all when omitted), newest first. */
  list(principal?: string): Promise<ConsentGrantRow[]>
  update(id: string, patch: ConsentGrantPatch): Promise<ConsentGrantRow>
  expireGrantedBefore(cutoff: Date): Promise<number>
  findLive(principal: string, purpose: string): Promise<ConsentGrantRow | null>
  revokeAllForPrincipal(principal: string, at: Date): Promise<number>
}

export interface PrivacyPolicyRepo {
  create(data: NewPolicy): Promise<PolicyRow>
  findById(id: string): Promise<PolicyRow | null>
  findByName(name: string): Promise<PolicyRow | null>
  listEnabled(): Promise<PolicyRow[]>
  listAll(): Promise<PolicyRow[]>
  update(id: string, patch: PolicyPatch): Promise<PolicyRow>
  delete(id: string): Promise<void>
}

export interface RetentionPolicyRepo {
  listEnabled(): Promise<RetentionPolicyRow[]>
  listAll(): Promise<RetentionPolicyRow[]>
  findBySubject(subject: string): Promise<RetentionPolicyRow | null>
  create(data: NewRetentionPolicy): Promise<RetentionPolicyRow>
  upsert(subject: string, create: NewRetentionPolicy, patch: RetentionPolicyPatch): Promise<RetentionPolicyRow>
  markSwept(id: string, at: Date): Promise<void>
}

export interface RetentionDataRepo {
  countBefore(subject: string, cutoff: Date): Promise<number>
  deleteBefore(subject: string, cutoff: Date): Promise<number>
  deleteScanRecordsFor(principal: string): Promise<number>
  deleteMemoriesFor(principal: string): Promise<number>
}

export interface ScanLedgerRepo {
  record(entry: NewScanLedgerEntry): Promise<Result<ScanLedgerRow>>
  list(): Promise<ScanLedgerRow[]>
}

export interface ComposioConnectionRepo {
  listMeta(): Promise<ComposioConnectionRow[]>
  updateMeta(id: string, json: string): Promise<void>
}

export interface VaultEntryRepo {
  listKeyPaths(): Promise<string[]>
}

/** Vault operations used by the key-rotation service. */
export interface VaultPort {
  retrieve(keyPath: string): Promise<Result<string>>
  rotate(keyPath: string, value: string): Promise<Result<{ keyPath: string }>>
}

export interface PrivacyRepositories {
  consentGrants: ConsentGrantRepo
  privacyPolicies: PrivacyPolicyRepo
  retentionPolicies: RetentionPolicyRepo
  retentionData: RetentionDataRepo
  scanLedger: ScanLedgerRepo
  composioConnections: ComposioConnectionRepo
  vaultEntries: VaultEntryRepo
}

// ---------------------------------------------------------------------------
// Binding
// ---------------------------------------------------------------------------

export interface PrivacyBinding {
  repos: PrivacyRepositories
  clock?: Clock
  vault?: VaultPort
}

let active: PrivacyBinding | undefined

/** Bind the repositories (and optional clock/vault) used by this subsystem. */
export function bindPrivacy(binding: PrivacyBinding): void {
  active = { ...binding, clock: binding.clock ?? systemClock }
}

/** Clear the active binding. */
export function unbindPrivacy(): void {
  active = undefined
}

/** Return the bound repositories or fail loudly when the module is not wired. */
export function privacyRepositories(): PrivacyRepositories {
  if (active === undefined) throw new Error('Privacy repositories are not bound.')
  return active.repos
}

/** Return the bound vault or fail loudly when the module is not wired. */
export function privacyVault(): VaultPort {
  if (active === undefined || active.vault === undefined) throw new Error('Privacy vault is not bound.')
  return active.vault
}

/** Current wall-clock millis from the bound clock (host clock when unbound). */
export function now(): number {
  return active?.clock?.now() ?? Date.now()
}

// ---------------------------------------------------------------------------
// In-memory binding
// ---------------------------------------------------------------------------

export interface PrivacySeed {
  /** Seed a data row; `subject` is supplied by the method, not by the caller. */
  putData(subject: string, row: Omit<RetentionDataRow, 'subject'>): void
  putConnection(id: string, metaJson: string): void
  putVaultEntry(keyPath: string, value: string): void
}

export interface InMemoryPrivacyRepositories extends PrivacyRepositories {
  seed: PrivacySeed
  vaultValues: Map<string, string>
}

function createId(prefix: string): () => string {
  let counter = 0
  return () => {
    counter += 1
    return `${prefix}_${counter.toString(36)}`
  }
}

function copy<T>(value: T): T {
  return { ...value }
}

function dataMatchesSubject(subject: string, row: RetentionDataRow, cutoff: Date): boolean {
  if (row.subject !== subject) return false
  if (row.createdAt.getTime() >= cutoff.getTime()) return false
  if (subject === 'archival_memory' && row.retentionClass === 'permanent') return false
  if (subject === 'dead_letter' && row.status !== 'resolved' && row.status !== 'discarded') return false
  return true
}

/** Build a self-contained implementation of every port. */
export function createInMemoryPrivacyRepositories(): InMemoryPrivacyRepositories {
  const grants = new Map<string, ConsentGrantRow>()
  const policies = new Map<string, PolicyRow>()
  const retentionPolicies = new Map<string, RetentionPolicyRow>()
  const data = new Map<string, RetentionDataRow>()
  const ledgerRows: ScanLedgerRow[] = []
  const connections = new Map<string, ComposioConnectionRow>()
  const vaultPaths: string[] = []
  const vaultValues = new Map<string, string>()

  const nextGrant = createId('grant')
  const nextPolicy = createId('policy')
  const nextRetentionPolicy = createId('rpol')
  const nextLedger = createId('scan')

  const policyOrder = (a: PolicyRow, b: PolicyRow): number =>
    a.priority - b.priority || a.createdAt - b.createdAt

  const findRetentionBySubject = (subject: string): RetentionPolicyRow | null => {
    for (const row of retentionPolicies.values()) if (row.subject === subject) return row
    return null
  }

  const consentGrants: ConsentGrantRepo = {
    async create(input) {
      const row: ConsentGrantRow = {
        ...input,
        id: nextGrant(),
        grantedAt: new Date(now()),
        revokedAt: null,
      }
      grants.set(row.id, row)
      return copy(row)
    },
    async findById(id) {
      const row = grants.get(id)
      return row === undefined ? null : copy(row)
    },
    async list(principal) {
      return [...grants.values()]
        .filter((row) => principal === undefined || principal === '' || row.principal === principal)
        .sort((a, b) => b.grantedAt.getTime() - a.grantedAt.getTime())
        .map(copy)
    },
    async update(id, patch) {
      const row = grants.get(id)
      if (row === undefined) throw new Error(`Consent grant '${id}' not found.`)
      Object.assign(row, patch)
      return copy(row)
    },
    async expireGrantedBefore(cutoff) {
      let count = 0
      for (const row of grants.values()) {
        if (row.status === 'granted' && row.expiresAt !== null && row.expiresAt.getTime() < cutoff.getTime()) {
          row.status = 'expired'
          count += 1
        }
      }
      return count
    },
    async findLive(principal, purpose) {
      for (const row of grants.values()) {
        if (row.principal === principal && row.purpose === purpose && row.status === 'granted') return copy(row)
      }
      return null
    },
    async revokeAllForPrincipal(principal, at) {
      let count = 0
      for (const row of grants.values()) {
        if (row.principal === principal && row.status !== 'revoked') {
          row.status = 'revoked'
          row.revokedAt = at
          count += 1
        }
      }
      return count
    },
  }

  const privacyPolicies: PrivacyPolicyRepo = {
    async create(input) {
      const row: PolicyRow = {
        ...input,
        id: nextPolicy(),
        isEnabled: input.isEnabled ?? true,
        createdAt: now(),
      }
      policies.set(row.id, row)
      return copy(row)
    },
    async findById(id) {
      const row = policies.get(id)
      return row === undefined ? null : copy(row)
    },
    async findByName(name) {
      for (const row of policies.values()) if (row.name === name) return copy(row)
      return null
    },
    async listEnabled() {
      return [...policies.values()].filter((row) => row.isEnabled).sort(policyOrder).map(copy)
    },
    async listAll() {
      return [...policies.values()].sort(policyOrder).map(copy)
    },
    async update(id, patch) {
      const row = policies.get(id)
      if (row === undefined) throw new Error(`Privacy policy '${id}' not found.`)
      Object.assign(row, patch)
      return copy(row)
    },
    async delete(id) {
      policies.delete(id)
    },
  }

  const retentionPolicyRepo: RetentionPolicyRepo = {
    async listEnabled() {
      return [...retentionPolicies.values()]
        .filter((row) => row.isEnabled)
        .sort((a, b) => a.subject.localeCompare(b.subject))
        .map(copy)
    },
    async listAll() {
      return [...retentionPolicies.values()]
        .sort((a, b) => a.subject.localeCompare(b.subject))
        .map(copy)
    },
    async findBySubject(subject) {
      const row = findRetentionBySubject(subject)
      return row === null ? null : copy(row)
    },
    async create(input) {
      const row: RetentionPolicyRow = {
        ...input,
        isEnabled: input.isEnabled ?? true,
        id: nextRetentionPolicy(),
        lastSweepAt: null,
      }
      retentionPolicies.set(row.id, row)
      return copy(row)
    },
    async upsert(subject, create, patch) {
      const existing = findRetentionBySubject(subject)
      if (existing === null) {
        const row: RetentionPolicyRow = { ...create, id: nextRetentionPolicy(), lastSweepAt: null }
        retentionPolicies.set(row.id, row)
        return copy(row)
      }
      Object.assign(existing, patch)
      return copy(existing)
    },
    async markSwept(id, at) {
      const row = retentionPolicies.get(id)
      if (row !== undefined) row.lastSweepAt = at
    },
  }

  const retentionData: RetentionDataRepo = {
    async countBefore(subject, cutoff) {
      let count = 0
      for (const row of data.values()) if (dataMatchesSubject(subject, row, cutoff)) count += 1
      return count
    },
    async deleteBefore(subject, cutoff) {
      let count = 0
      for (const [id, row] of data) {
        if (dataMatchesSubject(subject, row, cutoff)) {
          data.delete(id)
          count += 1
        }
      }
      return count
    },
    async deleteScanRecordsFor(principal) {
      let count = 0
      for (const [id, row] of data) {
        if (row.subject !== 'pii_scan') continue
        const ref = row.subjectRef ?? ''
        if (ref === principal || ref.includes(principal)) {
          data.delete(id)
          count += 1
        }
      }
      return count
    },
    async deleteMemoriesFor(principal) {
      let count = 0
      for (const [id, row] of data) {
        if (row.subject !== 'archival_memory') continue
        if ((row.content ?? '').includes(principal) || (row.keywordsJson ?? '').includes(principal)) {
          data.delete(id)
          count += 1
        }
      }
      return count
    },
  }

  const scanLedger: ScanLedgerRepo = {
    async record(entry) {
      const row: ScanLedgerRow = { ...entry, id: nextLedger(), createdAt: new Date(now()) }
      ledgerRows.push(row)
      return ok(copy(row))
    },
    async list() {
      return ledgerRows.map(copy)
    },
  }

  const composioConnections: ComposioConnectionRepo = {
    async listMeta() {
      return [...connections.values()].map(copy)
    },
    async updateMeta(id, json) {
      const row = connections.get(id)
      if (row !== undefined) row.connectionMetaJson = json
    },
  }

  const vaultEntries: VaultEntryRepo = {
    async listKeyPaths() {
      return [...vaultPaths]
    },
  }

  const seed: PrivacySeed = {
    putData(subject, row) {
      const stored: RetentionDataRow = { ...row, subject }
      data.set(stored.id, stored)
    },
    putConnection(id, metaJson) {
      connections.set(id, { id, connectionMetaJson: metaJson })
    },
    putVaultEntry(keyPath, value) {
      if (!vaultPaths.includes(keyPath)) vaultPaths.push(keyPath)
      vaultValues.set(keyPath, value)
    },
  }

  return {
    consentGrants,
    privacyPolicies,
    retentionPolicies: retentionPolicyRepo,
    retentionData,
    scanLedger,
    composioConnections,
    vaultEntries,
    seed,
    vaultValues,
  }
}

/** In-memory vault backed by the values map of the in-memory repositories. */
export function createInMemoryVault(initial?: Map<string, string>): VaultPort {
  const values = initial ?? new Map<string, string>()
  return {
    async retrieve(keyPath) {
      const value = values.get(keyPath)
      if (value === undefined) {
        return err(domainError('VAULT_KEY_MISSING', `No vault entry for '${keyPath}'.`, { details: { keyPath } }))
      }
      return ok(value)
    },
    async rotate(keyPath, value) {
      values.set(keyPath, value)
      return ok({ keyPath })
    },
  }
}

/** Bind a fresh in-memory store, optionally with a fake clock and a seed hook. */
export function bindInMemoryPrivacy(options?: {
  clock?: Clock
  vault?: VaultPort
  seed?: (repos: InMemoryPrivacyRepositories) => void
}): InMemoryPrivacyRepositories {
  const repos = createInMemoryPrivacyRepositories()
  options?.seed?.(repos)
  bindPrivacy({
    repos,
    clock: options?.clock,
    vault: options?.vault ?? createInMemoryVault(repos.vaultValues),
  })
  return repos
}
