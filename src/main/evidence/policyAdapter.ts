/**
 * The bridge from reviewed policy records to Nomos enforcement.
 *
 * A PolicyRecord is only binding through this adapter: it accepts approved
 * records only, refuses an ambiguous set, and maps each record to the
 * structured shape Nomos consumes (src/main/nomos/policy.ts).
 *
 * THE STATEMENT STAYS PROSE, WITH ONE EXCEPTION. The only machine-readable
 * part of a statement is an explicit deny clause, written exactly like this:
 *
 *   [deny-tool=<glob>]         tool-name glob (`*`, `?`) - repeatable, comma list
 *   [deny-capability=<cap>]    a Nomos capability - repeatable, comma list
 *
 * A behavioural or product policy carrying a clause denies the requests it
 * matches; without one it is context and never blocks. A prohibited or safety
 * policy is binding with or without a clause.
 */
import type { PolicyRecord } from './types'
import { ALL_CAPABILITIES, type Capability } from '../nomos/types'
import {
  adoptedPolicyMatches,
  adoptedPolicyVerdict,
  type AdoptedPolicy,
  type AdoptedPolicyDenyCondition,
  type PolicyRule
} from '../nomos/policy'

export type { AdoptedPolicy, AdoptedPolicyDenyCondition, AdoptedPolicyKind, AdoptedPolicyScope } from '../nomos/policy'

/** Why a policy set could not be adopted. Every refusal is a typed error, not
 *  a silent drop: an ambiguous registry must be resolved by a person. */
export type PolicyAdoptionErrorCode =
  | 'equal-precedence'
  | 'prohibited-without-principle'
  | 'deny-clause-malformed'
  | 'deny-capability-unknown'

export class PolicyAdoptionError extends Error {
  constructor(
    readonly code: PolicyAdoptionErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'PolicyAdoptionError'
  }
}

/**
 * Turn approved PolicyRecords into enforceable policies.
 *
 * - Only `reviewStatus: 'approved'` records are adopted; a candidate or a
 *   retired record is ignored (it was never promoted).
 * - A prohibited policy must link the approved principle it came from: a
 *   prohibition with no evidence trail is refused.
 * - Two adopted policies that can apply together may not share a precedence.
 *   A tie is refused, never resolved by list order. Personal and work never
 *   apply together, so their own precedences stay independent.
 */
export function loadPolicyRules(records: PolicyRecord[]): AdoptedPolicy[] {
  const approved = records.filter((record) => record.reviewStatus === 'approved')

  for (const record of approved) {
    if (record.rule === 'prohibited' && record.principleIds.length === 0) {
      throw new PolicyAdoptionError(
        'prohibited-without-principle',
        `${record.id}: a prohibited policy must link the approved principle it was promoted from`
      )
    }
  }

  refuseEqualPrecedence(approved)

  return approved
    .map((record) => {
      const deny = parseDenyCondition(record.statement, record.id)
      return {
        id: record.id,
        scope: record.scope,
        rule: record.rule,
        statement: record.statement,
        precedence: record.precedence,
        principleIds: [...record.principleIds],
        ...(deny ? { deny } : {})
      }
    })
    .sort((a, b) => b.precedence - a.precedence || a.id.localeCompare(b.id))
}

/**
 * The Nomos-shaped rule for one adopted policy: deny-only, so installing it
 * can never weaken a rule that already speaks. Vault scope is not judged here
 * (a single policy has no active scope to compare with) - the aggregate
 * `adoptedPolicyRule` filters by the process's vault before matching.
 */
export function policyToNomosRule(policy: AdoptedPolicy): PolicyRule {
  return ({ request }) => (adoptedPolicyMatches(policy, request) ? adoptedPolicyVerdict(policy) : null)
}

/** Scopes that can both apply to the same action: the same vault, or anything
 *  with a global policy. Personal and work never co-apply. */
function scopesOverlap(a: PolicyRecord['scope'], b: PolicyRecord['scope']): boolean {
  return a === b || a === 'global' || b === 'global'
}

function refuseEqualPrecedence(records: PolicyRecord[]): void {
  for (let i = 0; i < records.length; i += 1) {
    for (let j = i + 1; j < records.length; j += 1) {
      const a = records[i]
      const b = records[j]
      if (a.precedence !== b.precedence || !scopesOverlap(a.scope, b.scope)) continue
      throw new PolicyAdoptionError(
        'equal-precedence',
        `policies ${a.id} and ${b.id} share precedence ${a.precedence} and can both apply; resolve the tie explicitly`
      )
    }
  }
}

function clauseValues(raw: string, recordId: string, clause: string): string[] {
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  if (values.length === 0) {
    throw new PolicyAdoptionError('deny-clause-malformed', `${recordId}: ${clause} names no value`)
  }
  return values
}

function parseDenyCondition(statement: string, recordId: string): AdoptedPolicyDenyCondition | undefined {
  const tools = [...statement.matchAll(/\[deny-tool=([^\]]*)\]/gi)].flatMap((match) =>
    clauseValues(match[1], recordId, 'deny-tool')
  )
  const capabilities = [...statement.matchAll(/\[deny-capability=([^\]]*)\]/gi)].flatMap((match) =>
    clauseValues(match[1], recordId, 'deny-capability')
  )
  for (const capability of capabilities) {
    if (!(ALL_CAPABILITIES as readonly string[]).includes(capability)) {
      throw new PolicyAdoptionError(
        'deny-capability-unknown',
        `${recordId}: "${capability}" is not a Nomos capability`
      )
    }
  }
  if (tools.length === 0 && capabilities.length === 0) return undefined
  return {
    ...(tools.length > 0 ? { tools } : {}),
    ...(capabilities.length > 0 ? { capabilities: capabilities as Capability[] } : {})
  }
}
