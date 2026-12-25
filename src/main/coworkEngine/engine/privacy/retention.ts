// Retention sweeps and right-to-erasure.
//
// Every policy names a data subject with a TTL in days and a hard/soft delete
// posture. sweep() walks the enabled policies and deletes (or dry-run counts)
// rows older than each cutoff. Hard policies delete outright; soft policies
// never delete in-sweep because the audit ledger is hash-chained and pruning
// interior rows would break chain integrity. eraseAll() handles one principal.

import type { RetentionSubject } from '../shared/domainConstants'
import { RETENTION_SUBJECTS } from '../shared/domainConstants'
import { domainError, err, attempt } from './types'
import type { Result } from './types'
import { privacyRepositories, now } from './types'
import { z } from 'zod'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SweepOutcome {
  readonly subject: RetentionSubject
  readonly deleted: number
  readonly note?: string
  readonly dryRun: boolean
}

export interface RetentionPolicyView {
  readonly id: string
  readonly subject: RetentionSubject
  readonly days: number
  readonly hardDelete: boolean
  readonly description: string
  readonly isEnabled: boolean
  readonly lastSweepAt: string | null
}

const upsertSchema = z.object({
  days: z.number().int().min(1).max(3650).optional(),
  hardDelete: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
  description: z.string().max(2000).optional(),
})

export type RetentionUpsertInput = z.input<typeof upsertSchema>

const DAY_MS = 86_400_000

// ---------------------------------------------------------------------------
// Sweep
// ---------------------------------------------------------------------------

/**
 * Execute (or count) the deletion for one subject. Unknown subjects fail loudly
 * instead of silently no-op'ing, since a policy row for an unwired model is a bug.
 */
function sweepSubject(
  subject: string,
  cutoff: Date,
  dryRun: boolean,
): Promise<{ deleted: number; note?: string }> {
  const typedSubject = subject as RetentionSubject
  switch (typedSubject) {
    case 'telemetry':
    case 'recall':
    case 'pii_scan':
    case 'composio_execution':
    case 'compaction':
      return applyRetention(typedSubject, cutoff, dryRun)
    case 'archival_memory':
      return applyRetention(typedSubject, cutoff, dryRun)
    case 'dead_letter':
      return applyRetention(typedSubject, cutoff, dryRun)
    case 'audit':
      return Promise.resolve({
        deleted: 0,
        note: 'audit ledger is hash-chained: pruning requires a chain-preserving manual review, never the sweeper',
      })
    default: {
      const never: never = typedSubject
      return Promise.reject(
        domainError('RETENTION_SWEEP_FAILED', `No sweep contract wired for subject '${String(never)}'.`),
      )
    }
  }
}

async function applyRetention(
  subject: RetentionSubject,
  cutoff: Date,
  dryRun: boolean,
): Promise<{ deleted: number }> {
  const repo = privacyRepositories().retentionData
  if (dryRun) return { deleted: await repo.countBefore(subject, cutoff) }
  return { deleted: await repo.deleteBefore(subject, cutoff) }
}

/**
 * Run the retention sweep across all enabled policies. The first subject whose
 * deletion throws aborts the sweep with RETENTION_SWEEP_FAILED; already-made
 * deletions are safe to leave because deletion is idempotent w.r.t. the cutoff.
 */
async function sweep(dryRun = false): Promise<Result<SweepOutcome[]>> {
  return attempt(async () => {
    const rows = await privacyRepositories().retentionPolicies.listEnabled()
    const outcomes: SweepOutcome[] = []
    for (const row of rows) {
      const cutoff = new Date(now() - row.days * DAY_MS)
      let deleted: number
      let note: string | undefined
      if (!row.hardDelete) {
        deleted = 0
        note =
          row.subject === 'audit'
            ? 'soft policy: audit ledger rows are hash-chained; pruning requires a chain-preserving manual review'
            : 'soft policy: deletion deferred pending manual review'
      } else {
        const result = await sweepSubject(row.subject, cutoff, dryRun)
        deleted = result.deleted
        note = result.note
      }
      if (!dryRun) {
        await privacyRepositories().retentionPolicies.markSwept(row.id, new Date(now()))
      }
      outcomes.push({ subject: row.subject as RetentionSubject, deleted, note, dryRun })
    }
    return outcomes
  })
}

// ---------------------------------------------------------------------------
// Right-to-erasure
// ---------------------------------------------------------------------------

export interface EraseOutcome {
  readonly erased: number
  readonly scanRecordsDeleted: number
  readonly consentsRevoked: number
  readonly memoriesDeleted: number
}

/** Erase one principal's derivative scan rows, processing permission, and memories. */
async function eraseAll(principal: string): Promise<Result<EraseOutcome>> {
  if (typeof principal !== 'string' || principal.trim().length === 0) {
    return err(domainError('INVALID_INPUT', 'Right-to-erasure requires a principal identifier.', { details: { field: 'principal' } }))
  }
  return attempt(async () => {
    const trimmed = principal.trim()
    const repos = privacyRepositories()
    const scanDeleted = await repos.retentionData.deleteScanRecordsFor(trimmed)
    const consentRevoked = await repos.consentGrants.revokeAllForPrincipal(trimmed, new Date(now()))
    const memoriesDeleted = await repos.retentionData.deleteMemoriesFor(trimmed)
    return {
      erased: scanDeleted + consentRevoked + memoriesDeleted,
      scanRecordsDeleted: scanDeleted,
      consentsRevoked: consentRevoked,
      memoriesDeleted,
    }
  })
}

// ---------------------------------------------------------------------------
// Policy administration
// ---------------------------------------------------------------------------

function toView(row: {
  id: string
  subject: string
  days: number
  hardDelete: boolean
  description: string
  isEnabled: boolean
  lastSweepAt: Date | null
}): RetentionPolicyView {
  return {
    id: row.id,
    subject: row.subject as RetentionSubject,
    days: row.days,
    hardDelete: row.hardDelete,
    description: row.description,
    isEnabled: row.isEnabled,
    lastSweepAt: row.lastSweepAt === null ? null : row.lastSweepAt.toISOString(),
  }
}

/** List every retention policy (enabled and disabled), subject-ordered. */
async function list(): Promise<Result<RetentionPolicyView[]>> {
  return attempt(async () => {
    const rows = await privacyRepositories().retentionPolicies.listAll()
    return rows.map((row) => toView(row))
  })
}

/** Create or update the policy for one subject. Only provided fields change. */
async function upsert(
  subject: RetentionSubject,
  changes: RetentionUpsertInput,
): Promise<Result<RetentionPolicyView>> {
  if (!(RETENTION_SUBJECTS as readonly string[]).includes(subject)) {
    return err(domainError('INVALID_INPUT', `Unknown retention subject '${subject}'.`, { details: { field: 'subject' } }))
  }
  const parsed = upsertSchema.safeParse(changes)
  if (!parsed.success) {
    return err(
      domainError('INVALID_INPUT', `Retention policy failed validation: ${parsed.error.issues[0]?.message ?? 'invalid shape'}`, {
        details: { field: parsed.error.issues[0]?.path.join('.') ?? '' },
      }),
    )
  }
  const value = parsed.data
  return attempt(async () => {
    const row = await privacyRepositories().retentionPolicies.upsert(
      subject,
      {
        subject,
        days: value.days ?? 90,
        hardDelete: value.hardDelete ?? false,
        description: value.description ?? '',
        isEnabled: value.isEnabled ?? true,
      },
      {
        ...(value.days === undefined ? {} : { days: value.days }),
        ...(value.hardDelete === undefined ? {} : { hardDelete: value.hardDelete }),
        ...(value.isEnabled === undefined ? {} : { isEnabled: value.isEnabled }),
        ...(value.description === undefined ? {} : { description: value.description }),
      },
    )
    return toView(row)
  })
}

// ---------------------------------------------------------------------------
// Baseline seed
// ---------------------------------------------------------------------------

interface SeedPolicy {
  readonly subject: RetentionSubject
  readonly days: number
  readonly hardDelete: boolean
  readonly description: string
}

const BASELINE_POLICIES: ReadonlyArray<SeedPolicy> = [
  { subject: 'telemetry', days: 30, hardDelete: true, description: 'Telemetry events are operational counters — 30 days then hard delete.' },
  { subject: 'audit', days: 365, hardDelete: false, description: 'Hash-chained audit ledger: 365-day window, soft (chain-preserving manual review required).' },
  { subject: 'archival_memory', days: 180, hardDelete: true, description: 'Archival memories (non-permanent class) expire after 180 days.' },
  { subject: 'recall', days: 90, hardDelete: true, description: 'Run messages (conversation recall) are deleted after 90 days.' },
  { subject: 'pii_scan', days: 90, hardDelete: true, description: 'PII scan ledger rows (compliance artifacts) rotate after 90 days.' },
  { subject: 'composio_execution', days: 180, hardDelete: true, description: 'Brokered external executions (already-redacted payloads) after 180 days.' },
  { subject: 'dead_letter', days: 30, hardDelete: true, description: 'Terminal (resolved/discarded) dead-letter entries after 30 days.' },
  { subject: 'compaction', days: 365, hardDelete: true, description: 'Context compaction events after 365 days.' },
]

/** Seed the baseline retention policies; existing rows keep operator-tuned values. */
export async function ensureSeeded(): Promise<Result<{ seeded: number }>> {
  return attempt(async () => {
    let seeded = 0
    for (const policy of BASELINE_POLICIES) {
      const existing = await privacyRepositories().retentionPolicies.findBySubject(policy.subject)
      if (existing !== null) continue
      await privacyRepositories().retentionPolicies.create({ ...policy, isEnabled: true })
      seeded += 1
    }
    return { seeded }
  })
}

export const retention = {
  ensureSeeded,
  sweep,
  eraseAll,
  list,
  upsert,
} as const
