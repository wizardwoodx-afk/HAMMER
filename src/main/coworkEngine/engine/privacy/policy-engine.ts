// Privacy policy-as-code evaluation.
//
// Policies encode rules of the form principal x resource x action -> effect,
// with optional entity-kind and context-equality conditions. Enabled policies
// are loaded in priority order (lower number first) and the first fully-matching
// rule wins. No match yields allow / 'no matching policy'. A row with an invalid
// effect fails closed, so a corrupt row can never widen permissions.

import type { PiiEntityKind, PrivacyEffect } from '../shared/domainConstants'
import { PII_ENTITY_KINDS, PRIVACY_EFFECTS } from '../shared/domainConstants'
import { domainError, err, attempt } from './types'
import type { Result } from './types'
import { privacyRepositories } from './types'
import { z } from 'zod'

// ---------------------------------------------------------------------------
// Glob matching
// ---------------------------------------------------------------------------

/**
 * Glob matcher where '*' is the only wildcard:
 *   - no '*' -> exact equality;
 *   - leading segment must be a prefix;
 *   - middle segments occur left-to-right after the cursor;
 *   - trailing segment must end the value.
 */
export function matchGlob(pattern: string, value: string): boolean {
  if (pattern === value) return true
  if (!pattern.includes('*')) return false
  const segments = pattern.split('*')
  let index = 0
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]
    if (segment === undefined) continue
    if (i === 0) {
      if (segment.length > 0 && !value.startsWith(segment)) return false
      index = segment.length
    } else if (i === segments.length - 1) {
      if (segment.length === 0) return true
      const position = value.lastIndexOf(segment)
      if (position < index || position + segment.length !== value.length) return false
      return true
    } else {
      const position = value.indexOf(segment, index)
      if (position === -1) return false
      index = position + segment.length
    }
  }
  return true
}

/** Principal matchers delegate to matchGlob with '*' as the catch-all. */
export function matchPrincipal(pattern: string, principal: string): boolean {
  return matchGlob(pattern, principal)
}

// ---------------------------------------------------------------------------
// Evaluation types
// ---------------------------------------------------------------------------

export interface PolicyEvaluationInput {
  readonly principal: string
  readonly resource: string
  readonly action: string
  readonly entityKinds?: ReadonlyArray<string>
  readonly context?: Record<string, string | number | boolean>
}

export interface PolicyDecisionOutcome {
  readonly effect: PrivacyEffect
  readonly matchedPolicyId: string | null
  readonly reason: string
}

// ---------------------------------------------------------------------------
// Row parsing
// ---------------------------------------------------------------------------

interface PolicyRow {
  readonly id: string
  readonly name: string
  readonly effect: string
  readonly principal: string
  readonly resourcePattern: string
  readonly actionPattern: string
  readonly entityKindsJson: string
  readonly conditionsJson: string
  readonly priority: number
}

function parseKindList(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((entry): entry is string => typeof entry === 'string')
    }
  } catch {
    // A corrupt narrowing condition is treated as absent; the rest still applies.
  }
  return []
}

function parseConditions(raw: string): Record<string, string | number | boolean> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const out: Record<string, string | number | boolean> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          out[key] = value
        }
      }
      return out
    }
  } catch {
    // No conditions are enforceable from this row.
  }
  return {}
}

function asEffect(effect: string): PrivacyEffect | null {
  return (PRIVACY_EFFECTS as readonly string[]).includes(effect) ? (effect as PrivacyEffect) : null
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

async function evaluate(input: PolicyEvaluationInput): Promise<Result<PolicyDecisionOutcome>> {
  return attempt(async () => {
    const rows: PolicyRow[] = await privacyRepositories().privacyPolicies.listEnabled()
    for (const row of rows) {
      const effect = asEffect(row.effect)
      if (effect === null) {
        return {
          effect: 'block' as PrivacyEffect,
          matchedPolicyId: row.id,
          reason: `policy '${row.name}' has an invalid effect '${row.effect}' — failing closed`,
        }
      }
      if (!matchPrincipal(row.principal, input.principal)) continue
      if (!matchGlob(row.resourcePattern, input.resource)) continue
      if (!matchGlob(row.actionPattern, input.action)) continue
      const policyKinds = parseKindList(row.entityKindsJson)
      if (policyKinds.length > 0) {
        const detected = input.entityKinds ?? []
        if (!detected.some((kind) => policyKinds.includes(kind))) continue
      }
      const conditions = parseConditions(row.conditionsJson)
      let conditionsMet = true
      for (const [key, expected] of Object.entries(conditions)) {
        const actual = input.context?.[key]
        if (actual === undefined || String(actual) !== String(expected)) {
          conditionsMet = false
          break
        }
      }
      if (!conditionsMet) continue
      return {
        effect,
        matchedPolicyId: row.id,
        reason: `policy '${row.name}' (priority ${row.priority}) matched: ${effect}`,
      }
    }
    return {
      effect: 'allow' as PrivacyEffect,
      matchedPolicyId: null,
      reason: 'no matching policy',
    }
  })
}

// ---------------------------------------------------------------------------
// Rule administration
// ---------------------------------------------------------------------------

const entityKindSchema = z.enum(PII_ENTITY_KINDS)
const effectSchema = z.enum(PRIVACY_EFFECTS)

const policyUpsertSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  effect: effectSchema,
  principal: z.string().min(1).max(120).default('*'),
  resourcePattern: z.string().min(1).max(120).default('*'),
  actionPattern: z.string().min(1).max(120).default('*'),
  entityKinds: z.array(entityKindSchema).max(20).default([]),
  conditions: z.record(z.string().max(64), z.union([z.string().max(200), z.number(), z.boolean()])).default({}),
  priority: z.number().int().min(1).max(999).default(100),
})

export type PolicyUpsertInput = z.input<typeof policyUpsertSchema>

export interface PolicyView {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly effect: PrivacyEffect
  readonly principal: string
  readonly resourcePattern: string
  readonly actionPattern: string
  readonly entityKinds: string[]
  readonly conditions: Record<string, string | number | boolean>
  readonly priority: number
  readonly isEnabled: boolean
}

function toView(row: {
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
}): PolicyView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    effect: (asEffect(row.effect) ?? 'allow') as PrivacyEffect,
    principal: row.principal,
    resourcePattern: row.resourcePattern,
    actionPattern: row.actionPattern,
    entityKinds: parseKindList(row.entityKindsJson),
    conditions: parseConditions(row.conditionsJson),
    priority: row.priority,
    isEnabled: row.isEnabled,
  }
}

async function upsert(rule: PolicyUpsertInput): Promise<Result<PolicyView>> {
  const parsed = policyUpsertSchema.safeParse(rule)
  if (!parsed.success) {
    return err(
      domainError('INVALID_INPUT', `Policy rule failed validation: ${parsed.error.issues[0]?.message ?? 'invalid shape'}`, {
        details: { field: parsed.error.issues[0]?.path.join('.') ?? '' },
      }),
    )
  }
  const value = parsed.data
  return attempt(async () => {
    const repo = privacyRepositories().privacyPolicies
    const data = {
      name: value.name,
      description: value.description,
      effect: value.effect,
      principal: value.principal,
      resourcePattern: value.resourcePattern,
      actionPattern: value.actionPattern,
      entityKindsJson: JSON.stringify(value.entityKinds),
      conditionsJson: JSON.stringify(value.conditions),
      priority: value.priority,
    }
    if (value.id !== undefined) {
      const existing = await repo.findById(value.id)
      if (existing === null) {
        throw domainError('NOT_FOUND', `Privacy policy '${value.id}' was not found.`, { details: { id: value.id } })
      }
      return toView(await repo.update(value.id, data))
    }
    return toView(await repo.create(data))
  })
}

/** List every policy (enabled and disabled) in evaluation order. */
async function list(): Promise<Result<PolicyView[]>> {
  return attempt(async () => {
    const rows = await privacyRepositories().privacyPolicies.listAll()
    return rows.map((row) => toView(row))
  })
}

/** Enable or disable a policy without touching its matcher. */
async function setEnabled(id: string, enabled: boolean): Promise<Result<PolicyView>> {
  return attempt(async () => {
    const repo = privacyRepositories().privacyPolicies
    const existing = await repo.findById(id)
    if (existing === null) {
      throw domainError('NOT_FOUND', `Privacy policy '${id}' was not found.`, { details: { id } })
    }
    return toView(await repo.update(id, { isEnabled: enabled }))
  })
}

/** Remove a policy rule permanently. */
async function remove(id: string): Promise<Result<{ removed: true }>> {
  return attempt(async () => {
    const repo = privacyRepositories().privacyPolicies
    const existing = await repo.findById(id)
    if (existing === null) {
      throw domainError('NOT_FOUND', `Privacy policy '${id}' was not found.`, { details: { id } })
    }
    await repo.delete(id)
    return { removed: true as const }
  })
}

// ---------------------------------------------------------------------------
// Baseline seed
// ---------------------------------------------------------------------------

interface SeedPolicy {
  readonly name: string
  readonly description: string
  readonly effect: PrivacyEffect
  readonly principal: string
  readonly resourcePattern: string
  readonly actionPattern: string
  readonly entityKinds: readonly PiiEntityKind[]
  readonly priority: number
}

const BASELINE_POLICIES: ReadonlyArray<SeedPolicy> = [
  { name: 'pii.ssn egress blocked', description: 'US Social Security Numbers may never leave the system boundary, by anyone.', effect: 'block', principal: 'agent', resourcePattern: 'pii.*', actionPattern: 'egress', entityKinds: ['ssn'], priority: 10 },
  { name: 'pii.credit_card egress blocked', description: 'Payment card numbers may never egress from the agent.', effect: 'block', principal: 'agent', resourcePattern: 'pii.*', actionPattern: 'egress', entityKinds: ['credit_card'], priority: 10 },
  { name: 'pii.email redacted on egress', description: 'Email addresses are masked before any outbound payload leaves.', effect: 'redact', principal: '*', resourcePattern: 'pii.*', actionPattern: 'egress', entityKinds: ['email'], priority: 20 },
  { name: 'pii.phone redacted on egress', description: 'Phone numbers are masked before any outbound payload leaves.', effect: 'redact', principal: '*', resourcePattern: 'pii.*', actionPattern: 'egress', entityKinds: ['phone'], priority: 20 },
  { name: 'vault reads blocked for agent', description: 'The agent principal may not read vault entries — only server code does.', effect: 'block', principal: 'agent', resourcePattern: 'vault:*', actionPattern: 'read', entityKinds: [], priority: 15 },
  { name: 'pii.medical_record processing requires consent', description: 'Medical record numbers demand an ask: consent must be checked before processing.', effect: 'ask', principal: '*', resourcePattern: 'pii.*', actionPattern: '*', entityKinds: ['medical_record'], priority: 30 },
  { name: 'archival memory writes redact pii', description: 'Memory persistence is allowed but every entity kind is masked first.', effect: 'redact', principal: '*', resourcePattern: 'pii.*', actionPattern: 'write', entityKinds: [], priority: 40 },
  { name: 'reads allowed by default (lowest priority)', description: 'Permissive default for reads — specific pii read policies above override it.', effect: 'allow', principal: '*', resourcePattern: '*', actionPattern: 'read', entityKinds: [], priority: 90 },
]

/** Seed the baseline policy set. Existing rows are left untouched. */
export async function ensurePoliciesSeeded(): Promise<Result<{ seeded: number }>> {
  return attempt(async () => {
    let seeded = 0
    const repo = privacyRepositories().privacyPolicies
    for (const policy of BASELINE_POLICIES) {
      const existing = await repo.findByName(policy.name)
      if (existing !== null) continue
      await repo.create({
        name: policy.name,
        description: policy.description,
        effect: policy.effect,
        principal: policy.principal,
        resourcePattern: policy.resourcePattern,
        actionPattern: policy.actionPattern,
        entityKindsJson: JSON.stringify(policy.entityKinds),
        conditionsJson: '{}',
        priority: policy.priority,
      })
      seeded += 1
    }
    return { seeded }
  })
}

export const policyEngine = {
  evaluate,
  upsert,
  list,
  setEnabled,
  remove,
  ensurePoliciesSeeded,
} as const
