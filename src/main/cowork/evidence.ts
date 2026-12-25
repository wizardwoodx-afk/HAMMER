import type { CoworkEvidence, CoworkTaskState } from '@shared/cowork'

/**
 * The evidence ledger.
 *
 * WHY EVIDENCE NEEDS A LEDGER. `CoworkEvidence.status` already distinguishes
 * verified from inferred from unavailable. What it cannot express is *when the
 * claim stopped being true*. An artifact hash recorded on Monday says nothing
 * about a file that changed on Tuesday, and a "verified" that is quietly stale
 * is worse than an "unavailable" — it is a false assurance with a green tick.
 *
 * THE RULE. Every piece of evidence carries a `fresh` flag. This module owns the
 * only definition of what makes it true: a maximum age, and a set of kinds that
 * can go stale at all. Reading a case does not merely count evidence; it asks
 * the ledger whether the evidence still supports the state.
 *
 * WHAT IT DOES NOT DO. It does not verify anything. It does not open files or
 * call services. It answers "given what was recorded, and when, does this still
 * hold?" — which is a question about time and about policy, not about the world.
 */

/** Evidence kinds that cannot go stale: a human decision is a decision. */
const IMMUTABLE_KINDS: ReadonlySet<CoworkEvidence['kind']> = new Set(['approval', 'policy'])

export interface FreshnessPolicy {
  /** Maximum age before `read-back` and `log` evidence is no longer fresh. */
  readonly readBackMaxAgeMs: number
  /** Maximum age before an `artifact` hash is no longer fresh. */
  readonly artifactMaxAgeMs: number
}

/**
 * Defaults chosen to match how the work is actually used.
 *
 * An artifact that has not been re-read in a day is treated as stale: files in a
 * working tree change without anyone telling the case. A read-back older than
 * ten minutes is stale because the thing it read may have moved. Approvals and
 * policy citations never expire on age alone — they expire when revoked.
 */
export const DEFAULT_FRESHNESS: FreshnessPolicy = {
  readBackMaxAgeMs: 10 * 60 * 1000,
  artifactMaxAgeMs: 24 * 60 * 60 * 1000
}

export type EvidenceRefusalCode =
  | 'unknown-kind'
  | 'not-evidence'
  | 'stale'
  | 'unavailable'
  | 'inferred'
  | 'unknown'
  | 'unreadable-time'

export interface EvidenceVerdict {
  readonly ok: boolean
  readonly code?: EvidenceRefusalCode
  readonly message?: string
  /** How old the evidence is, in ms, when the timestamp could be read. */
  readonly ageMs?: number
}

/** Parse an ISO-8601 instant, refusing anything that is not one. */
function instantOf(iso: string): number {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) {
    throw new RangeError(`"${iso}" is not a readable ISO-8601 instant.`)
  }
  return ms
}

/**
 * Is this one piece of evidence usable right now?
 *
 * A verdict of `ok: false` never means "the claim is false" — it means the
 * ledger cannot stand behind it. That distinction matters: a stale artifact is
 * not a failed artifact.
 */
export function assessEvidence(
  evidence: CoworkEvidence,
  now: string,
  policy: FreshnessPolicy = DEFAULT_FRESHNESS
): EvidenceVerdict {
  const nowMs = instantOf(now)
  const createdMs = instantOf(evidence.createdAt)
  const ageMs = nowMs - createdMs

  if (ageMs < 0) {
    return {
      ok: false,
      code: 'unreadable-time',
      message: `Evidence "${evidence.label}" was recorded at ${evidence.createdAt}, which is after the reference time.`,
      ageMs
    }
  }

  switch (evidence.status) {
    case 'verified':
      break
    case 'inferred':
      return {
        ok: false,
        code: 'inferred',
        message: `Evidence "${evidence.label}" is inferred, not verified.`,
        ageMs
      }
    case 'unavailable':
      return {
        ok: false,
        code: 'unavailable',
        message: `Evidence "${evidence.label}" was never available.`,
        ageMs
      }
    case 'unknown':
      return {
        ok: false,
        code: 'unknown',
        message: `Evidence "${evidence.label}" has an unknown status.`,
        ageMs
      }
    default:
      return {
        ok: false,
        code: 'unknown-kind',
        message: `Evidence "${evidence.label}" has an unrecognised status "${String(evidence.status)}".`,
        ageMs
      }
  }

  /* An explicit `fresh: false` is a withdrawal, whatever the age says. */
  if (evidence.fresh === false) {
    return { ok: false, code: 'stale', message: `Evidence "${evidence.label}" was marked stale.`, ageMs }
  }

  if (IMMUTABLE_KINDS.has(evidence.kind)) return { ok: true, ageMs }

  const limit =
    evidence.kind === 'artifact'
      ? policy.artifactMaxAgeMs
      : evidence.kind === 'read-back' || evidence.kind === 'log'
        ? policy.readBackMaxAgeMs
        : undefined

  /* An unlisted kind has no expiry rule, so it is trusted as recorded. */
  if (limit === undefined) return { ok: true, ageMs }

  if (ageMs > limit) {
    return {
      ok: false,
      code: 'stale',
      message: `Evidence "${evidence.label}" is ${Math.round(ageMs / 1000)}s old, past the ${Math.round(limit / 1000)}s limit for ${evidence.kind}.`,
      ageMs
    }
  }

  return { ok: true, ageMs }
}

/** A criterion on a completion passport, as it stands right now. */
export interface CriterionAssessment {
  readonly criterionId: string
  readonly text: string
  readonly status: 'verified' | 'inferred' | 'unavailable' | 'unknown'
  readonly supportedBy: readonly string[]
  readonly missing: readonly string[]
  readonly ok: boolean
}

export interface CompletionAssessment {
  readonly caseId: string
  readonly state: CoworkTaskState
  readonly allVerified: boolean
  readonly criteria: readonly CriterionAssessment[]
  /** Criteria that are not backed by usable evidence. */
  readonly unresolved: readonly string[]
  /** One sentence a person can read. */
  readonly summary: string
}

export interface AssessCompletionInput {
  caseId: string
  state: CoworkTaskState
  criteria: ReadonlyArray<{ id: string; text: string; evidenceIds: readonly string[] }>
  evidence: readonly CoworkEvidence[]
  now: string
  policy?: FreshnessPolicy
}

/**
 * May this case be called complete?
 *
 * Completeness is not "every criterion has an evidence id attached". It is
 * "every criterion has evidence that is still usable". A case whose evidence
 * went stale overnight is not complete this morning, and saying otherwise is
 * the single most expensive lie a governance framework can tell.
 */
export function assessCompletion(input: AssessCompletionInput): CompletionAssessment {
  const { caseId, state, criteria, evidence, now } = input
  const policy = input.policy ?? DEFAULT_FRESHNESS
  const byId = new Map(evidence.map((e) => [e.id, e]))

  const assessed: CriterionAssessment[] = criteria.map((criterion) => {
    const supportedBy: string[] = []
    const missing: string[] = []

    for (const id of criterion.evidenceIds) {
      const item = byId.get(id)
      if (!item) {
        missing.push(id)
        continue
      }
      const verdict = assessEvidence(item, now, policy)
      if (verdict.ok) supportedBy.push(id)
      else missing.push(id)
    }

    /* A criterion with no evidence at all is not verified by absence. */
    const ok = criterion.evidenceIds.length > 0 && missing.length === 0

    const status: CriterionAssessment['status'] = ok
      ? 'verified'
      : supportedBy.length > 0
        ? 'inferred'
        : criterion.evidenceIds.length === 0
          ? 'unknown'
          : 'unavailable'

    return {
      criterionId: criterion.id,
      text: criterion.text,
      status,
      supportedBy,
      missing,
      ok
    }
  })

  const unresolved = assessed.filter((c) => !c.ok).map((c) => c.criterionId)
  const allVerified = assessed.length > 0 && unresolved.length === 0

  let summary: string
  if (assessed.length === 0) {
    summary = 'This case has no success criteria, so completion cannot be established.'
  } else if (allVerified) {
    summary = `All ${assessed.length} success criteria are backed by usable evidence.`
  } else if (unresolved.length === assessed.length) {
    summary = `None of the ${assessed.length} success criteria are backed by usable evidence.`
  } else {
    summary = `${assessed.length - unresolved.length} of ${assessed.length} success criteria are backed by usable evidence; ${unresolved.length} remain unresolved.`
  }

  return {
    caseId,
    state,
    allVerified,
    criteria: assessed,
    unresolved,
    summary
  }
}

/**
 * A state is consistent with its evidence only if it is one of these.
 *
 * A case may not sit in `completed` unless every criterion verifies; it may not
 * sit in `verifying` with nothing recorded; and a case in `partial` must have
 * at least one verified criterion and at least one that is not, or the word
 * "partial" is doing no work.
 */
export function stateMatchesEvidence(
  state: CoworkTaskState,
  assessment: CompletionAssessment
): { consistent: true } | { consistent: false; reason: string } {
  const total = assessment.criteria.length

  if (state === 'completed' && !assessment.allVerified) {
    return {
      consistent: false,
      reason: `A case in "completed" needs every success criterion verified; ${assessment.unresolved.length} of ${total} are not.`
    }
  }

  if (state === 'partial') {
    const verified = total - assessment.unresolved.length
    if (total === 0) {
      return { consistent: false, reason: 'A case in "partial" needs success criteria to be partial against.' }
    }
    if (verified === 0) {
      return {
        consistent: false,
        reason: 'A case in "partial" needs at least one verified criterion; none are.'
      }
    }
    if (verified === total) {
      return {
        consistent: false,
        reason: 'A case with every criterion verified belongs in "completed", not "partial".'
      }
    }
  }

  if (state === 'verifying' && total === 0) {
    return {
      consistent: false,
      reason: 'A case in "verifying" has no success criteria recorded, so there is nothing to verify.'
    }
  }

  return { consistent: true }
}