// Purpose-bound processing permissions.
//
// A grant answers: did principal P grant processing of entity kinds K for
// purpose U, and is that grant still alive? Grants are purpose-scoped and
// optionally refined by a scope string. Revocation wins: the latest decision
// touching a kind (grant time or revoke time) is authoritative. Expiry is
// enforced against the wall clock. check() never throws on missing consent —
// it returns the missing kinds so callers can surface CONSENT_REQUIRED.

import type { PiiEntityKind } from '../shared/domainConstants'
import { PII_ENTITY_KINDS } from '../shared/domainConstants'
import { domainError, err, attempt } from './types'
import type { DomainError, Result } from './types'
import { privacyRepositories, now } from './types'
import { z } from 'zod'

// ---------------------------------------------------------------------------
// Error helper
// ---------------------------------------------------------------------------

/** The canonical CONSENT_REQUIRED error, carrying the missing kinds. */
export function consentError(missing: ReadonlyArray<PiiEntityKind>): DomainError {
  return domainError(
    'CONSENT_REQUIRED',
    `Processing requires consent for: ${missing.join(', ')}.`,
    { details: { missingKinds: missing.join(',') } },
  )
}

// ---------------------------------------------------------------------------
// Inputs & views
// ---------------------------------------------------------------------------

const grantSchema = z.object({
  principal: z.string().min(1).max(200),
  purpose: z.string().min(1).max(120),
  scope: z.string().min(1).max(120).default('*'),
  grantedKinds: z.array(z.enum(PII_ENTITY_KINDS)).min(1).max(20),
  expiresAt: z.date().nullable().default(null),
  note: z.string().max(1000).default(''),
})

export type ConsentGrantInput = z.input<typeof grantSchema>

export interface ConsentGrantView {
  readonly id: string
  readonly principal: string
  readonly purpose: string
  readonly scope: string
  readonly grantedKinds: PiiEntityKind[]
  readonly status: string
  readonly grantedAt: string
  readonly revokedAt: string | null
  readonly expiresAt: string | null
  readonly note: string
}

export interface ConsentCheckResult {
  readonly allowed: boolean
  readonly missingKinds: PiiEntityKind[]
}

// ---------------------------------------------------------------------------
// Row helpers
// ---------------------------------------------------------------------------

interface GrantRow {
  readonly id: string
  readonly principal: string
  readonly purpose: string
  readonly scope: string
  readonly grantedKindsJson: string
  readonly status: string
  readonly grantedAt: Date
  readonly revokedAt: Date | null
  readonly expiresAt: Date | null
  readonly note: string
}

function parseKinds(raw: string): PiiEntityKind[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (entry): entry is PiiEntityKind =>
          typeof entry === 'string' && (PII_ENTITY_KINDS as readonly string[]).includes(entry),
      )
    }
  } catch {
    // A corrupt kinds column confers no consent.
  }
  return []
}

function toView(row: GrantRow): ConsentGrantView {
  return {
    id: row.id,
    principal: row.principal,
    purpose: row.purpose,
    scope: row.scope,
    grantedKinds: parseKinds(row.grantedKindsJson),
    status: row.status,
    grantedAt: row.grantedAt.toISOString(),
    revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
    expiresAt: row.expiresAt === null ? null : row.expiresAt.toISOString(),
    note: row.note,
  }
}

function coversKind(row: GrantRow, kind: PiiEntityKind): boolean {
  return parseKinds(row.grantedKindsJson).includes(kind)
}

function purposeMatches(row: GrantRow, purpose: string): boolean {
  return row.purpose === purpose || row.purpose === '*'
}

function scopeApplies(row: GrantRow, purpose: string): boolean {
  return row.scope === '*' || row.scope === purpose
}

function isLive(row: GrantRow, at: number): boolean {
  return row.status === 'granted' && (row.expiresAt === null || row.expiresAt.getTime() > at)
}

// ---------------------------------------------------------------------------
// Registry operations
// ---------------------------------------------------------------------------

export const consent = {
  /** Record a grant: principal -> purpose -> kinds, optionally scoped and expiring. */
  async grant(input: ConsentGrantInput): Promise<Result<ConsentGrantView>> {
    const parsed = grantSchema.safeParse(input)
    if (!parsed.success) {
      return err(
        domainError('INVALID_INPUT', `Consent grant failed validation: ${parsed.error.issues[0]?.message ?? 'invalid shape'}`, {
          details: { field: parsed.error.issues[0]?.path.join('.') ?? '' },
        }),
      )
    }
    const value = parsed.data
    return attempt(async () => {
      const row = await privacyRepositories().consentGrants.create({
        principal: value.principal,
        purpose: value.purpose,
        scope: value.scope,
        grantedKindsJson: JSON.stringify(value.grantedKinds),
        status: 'granted',
        expiresAt: value.expiresAt,
        note: value.note,
      })
      return toView(row)
    })
  },

  /** Revoke a grant by id; the row is kept as history with revokedAt stamped. */
  async revoke(id: string, reason?: string): Promise<Result<ConsentGrantView>> {
    return attempt(async () => {
      const existing = await privacyRepositories().consentGrants.findById(id)
      if (existing === null) {
        throw domainError('NOT_FOUND', `Consent grant '${id}' was not found.`, { details: { id } })
      }
      if (existing.status === 'revoked') {
        throw domainError('CONFLICT', `Consent grant '${id}' is already revoked.`, { details: { id } })
      }
      const suffix = typeof reason === 'string' && reason.length > 0 ? ` Revocation reason: ${reason.slice(0, 500)}` : ''
      const row = await privacyRepositories().consentGrants.update(id, {
        status: 'revoked',
        revokedAt: new Date(now()),
        note: `${existing.note}${suffix}`.slice(0, 1000),
      })
      return toView(row)
    })
  },

  /**
   * Check whether kinds may be processed by principal for purpose. For each
   * kind, the newest decision (revokedAt when revoked, else grantedAt) wins;
   * expiry filters rows against the current clock.
   */
  async check(
    principal: string,
    purpose: string,
    kinds: ReadonlyArray<PiiEntityKind>,
  ): Promise<Result<ConsentCheckResult>> {
    if (typeof principal !== 'string' || principal.length === 0) {
      return err(domainError('INVALID_INPUT', 'Consent check requires a principal.', { details: { field: 'principal' } }))
    }
    if (typeof purpose !== 'string' || purpose.length === 0) {
      return err(domainError('INVALID_INPUT', 'Consent check requires a purpose.', { details: { field: 'purpose' } }))
    }
    const requested = [...new Set(kinds)]
    return attempt(async () => {
      const at = now()
      const rows: GrantRow[] = await privacyRepositories().consentGrants.list(principal)
      const relevant = rows.filter((row) => purposeMatches(row, purpose) && scopeApplies(row, purpose))
      const missing: PiiEntityKind[] = []
      for (const kind of requested) {
        const touching = relevant
          .filter((row) => coversKind(row, kind))
          .map((row) => ({ row, decisionAt: (row.revokedAt ?? row.grantedAt).getTime() }))
          .sort((a, b) => b.decisionAt - a.decisionAt)
        const latest = touching[0]
        const allowed = latest !== undefined && isLive(latest.row, at)
        if (!allowed) missing.push(kind)
      }
      return { allowed: missing.length === 0, missingKinds: missing }
    })
  },

  /** List grants, newest first, optionally filtered by principal. */
  async list(principal?: string): Promise<Result<ConsentGrantView[]>> {
    return attempt(async () => {
      const rows: GrantRow[] = await privacyRepositories().consentGrants.list(principal)
      return rows.map((row) => toView(row))
    })
  },

  /** Fold expired-but-still-granted rows into status 'expired' without deleting history. */
  async purgeExpired(): Promise<Result<{ expired: number }>> {
    return attempt(async () => {
      const expired = await privacyRepositories().consentGrants.expireGrantedBefore(new Date(now()))
      return { expired }
    })
  },
} as const

// Public namespace for the consent registry.
export const consentRegistry = consent
