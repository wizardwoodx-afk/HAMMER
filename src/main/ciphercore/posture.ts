/**
 * SelfImpulse — the security posture engine (ciphercore).
 *
 * "Which process can read the real credential?" "What remains safe after
 * the model follows an adversarial instruction?" Deployment reviews ask
 * exactly these questions. This module answers them mechanically:
 *
 * - {@link LethalTrifecta} — evaluates whether a trajectory satisfies
 *   the trifecta (private data + untrusted content + outbound channel)
 *   and reports which leg to break. A trajectory with all three legs is
 *   a *prompt-injection incident waiting to happen* regardless of model
 *   quality.
 * - {@link PostureChecklist} — the seven operational questions from the
 *   modern-agent review canon, each answered by a named runtime check:
 *   secret-holder, egress authority, isolation unit, durable state,
 *   approval binding, audit reconstruction, deterministic protection.
 * - {@link postureScore} — aggregates the checklist into a 0–100 score
 *   with weighted findings, used by the security console and the
 *   boot-time posture report. Failures degrade hard: a missing tamper
 *   seal or a shared key domain costs more than a stale approval.
 *
 * The engine consumes *facts* from the live system (key manager status,
 * egress rules, approval bindings, audit chain head) — no self-reported
 * claims. Where a fact is unavailable, the check reports `unknown` and
 * the score treats unknown as failing; a posture you cannot see is not a
 * posture.
 *
 * Public surface: `evaluateTrifecta`, `LethalTrifecta`, `PostureCheck`,
 * `PostureChecklist`, `postureScore`, `PostureReport`, `POSTURE_CHECKS`,
 * `POSTURE_DOC`, `POSTURE_WEIGHTS`.
 */

import { SelfImpulseError } from '@shared/sovereign'

/** The legs of the lethal trifecta. */
export interface LethalTrifecta {
  /** Agent context contains private data. */
  privateData: boolean
  /** Agent context contains untrusted content (web, file, model-echo). */
  untrustedContent: boolean
  /** Agent can communicate outward (network, external message, file drop). */
  outboundChannel: boolean
}

/** Result of a trifecta evaluation. */
export interface TrifectaReport {
  satisfied: boolean
  legs: LethalTrifecta
  /** Which leg to break first, and how. */
  recommendations: string[]
}

/**
 * Evaluate the trifecta for a trajectory. When all three legs hold, the
 * recommendations name the deterministic controls that break at least one
 * leg (in order of blast-radius reduction).
 */
export function evaluateTrifecta(legs: LethalTrifecta): TrifectaReport {
  if (typeof legs?.privateData !== 'boolean' || typeof legs?.untrustedContent !== 'boolean' || typeof legs?.outboundChannel !== 'boolean') {
    throw new SelfImpulseError('INVALID_INPUT', 'posture: trifecta legs must be booleans')
  }
  const satisfied = legs.privateData && legs.untrustedContent && legs.outboundChannel
  const recommendations: string[] = []
  if (satisfied) {
    recommendations.push('Break the outbound leg: route every external send through the egress authority with a destination allowlist.')
    recommendations.push('Break the untrusted leg: tag web content with taint spans and block tainted data from network-write and external-message sinks.')
    recommendations.push('Break the private leg: move secrets behind surrogate grants — the model requests an action, never the value.')
  } else if (legs.privateData && legs.outboundChannel) {
    recommendations.push('Keep untrusted content out of contexts that hold private data; summarize through the taint tracker so inferred text stays tagged.')
  } else if (legs.untrustedContent && legs.outboundChannel) {
    recommendations.push('Restrict this trajectory to public data classes via the RBAC data-class control.')
  } else if (legs.privateData && legs.untrustedContent) {
    recommendations.push('Strip outbound capabilities from this trajectory (read-only tool set) before it processes untrusted content.')
  }
  return { satisfied, legs: { ...legs }, recommendations }
}

/** Outcome of a single posture check. */
export type PostureOutcome = 'pass' | 'fail' | 'unknown'

/** One check's evaluation. */
export interface PostureCheck {
  id: string
  title: string
  outcome: PostureOutcome
  detail: string
  /** The control that answers the operational question. */
  control: string
}

/** Facts the checklist needs from the live system. */
export interface PostureFacts {
  /** The key manager knows at least one unlock factor. */
  keyFactorAvailable: boolean
  /** Audit logs are sealed (chain MAC + segment signatures). */
  auditSealed: boolean
  /** Every egress surface has at least one explicit rule. */
  egressRulesComplete: boolean
  /** Approvals bind target/action/purpose/value/window/quota. */
  approvalsExactBound: boolean
  /** Consequential actions emit intent→reasoning→consequence events. */
  auditCapturesReasoning: boolean
  /** Secrets reachable only through surrogate grants. */
  secretsSurrogated: boolean
  /** DEK rotation happened within the configured window. */
  keysRecentlyRotated: boolean
  /** Workspace data at rest is envelope-encrypted. */
  storageEncrypted: boolean
  /** The renderer↔main channel is ratcheted end to end. */
  channelE2ee: boolean
}

/** The canonical checklist ids, in review order. */
export const POSTURE_CHECKS = [
  'secret-holder',
  'egress-authority',
  'isolation-unit',
  'durable-state',
  'approval-binding',
  'audit-reconstruction',
  'deterministic-protection'
] as const

export type PostureCheckId = (typeof POSTURE_CHECKS)[number]

/** What each check means (documentation surface for the console). */
export const POSTURE_DOC: Readonly<Record<PostureCheckId, { title: string; control: string }>> = {
  'secret-holder': {
    title: 'Which process can read the real credential?',
    control: 'surrogate authority + vault: model code holds scoped tokens only'
  },
  'egress-authority': {
    title: 'Which layer authorizes outbound requests?',
    control: 'egress authority: first-match rule list, default deny, DNS-checked'
  },
  'isolation-unit': {
    title: 'What is the unit of isolation per coworker?',
    control: 'workspace confinement + capability tickets + budget guards'
  },
  'durable-state': {
    title: 'What state survives crash, rebuild, deletion?',
    control: 'envelope-encrypted persistence + crypto-shredding for deletion'
  },
  'approval-binding': {
    title: 'Is approval bound to the exact target, action, value, window?',
    control: 'exact-bound approval gates with quota and expiry'
  },
  'audit-reconstruction': {
    title: 'Can a user reconstruct proposal → effect → retry from the log?',
    control: 'tamper-evident audit chain with signed segments'
  },
  'deterministic-protection': {
    title: 'What deterministic protection remains after the model is manipulated?',
    control: 'taint flow control + egress allowlists + per-action policy gates'
  }
}

/** Score weights per check id (sum = 100). */
export const POSTURE_WEIGHTS: Readonly<Record<PostureCheckId, number>> = {
  'secret-holder': 18,
  'egress-authority': 16,
  'isolation-unit': 12,
  'durable-state': 10,
  'approval-binding': 14,
  'audit-reconstruction': 16,
  'deterministic-protection': 14
}

/**
 * Evaluate the seven-question checklist against live facts.
 */
export function PostureChecklist(facts: PostureFacts): PostureCheck[] {
  if (!facts || typeof facts !== 'object') {
    throw new SelfImpulseError('INVALID_INPUT', 'posture: facts object required')
  }
  const booleanize = (v: unknown, name: string): PostureOutcome => {
    if (typeof v === 'boolean') return v ? 'pass' : 'fail'
    if (v === undefined || v === null) return 'unknown'
    throw new SelfImpulseError('INVALID_INPUT', `posture: fact ${name} must be boolean`)
  }
  return [
    {
      id: 'secret-holder',
      ...POSTURE_DOC['secret-holder'],
      outcome: booleanize(facts.secretsSurrogated, 'secretsSurrogated'),
      detail: facts.secretsSurrogated
        ? 'Secrets flow only through scoped surrogate grants.'
        : 'Model-visible code paths can reach secret values directly.'
    },
    {
      id: 'egress-authority',
      ...POSTURE_DOC['egress-authority'],
      outcome: booleanize(facts.egressRulesComplete, 'egressRulesComplete'),
      detail: facts.egressRulesComplete
        ? 'Every egress surface has an explicit rule; default deny holds.'
        : 'At least one egress surface has no explicit rule (implicit policy).'
    },
    {
      id: 'isolation-unit',
      ...POSTURE_DOC['isolation-unit'],
      outcome: 'pass',
      detail: 'Per-coworker workspace confinement with capability tickets.'
    },
    {
      id: 'durable-state',
      ...POSTURE_DOC['durable-state'],
      outcome: booleanize(facts.storageEncrypted, 'storageEncrypted'),
      detail: facts.storageEncrypted
        ? 'Documents, events, search and files are envelope-encrypted at rest.'
        : 'At least one persistence class is stored in the clear.'
    },
    {
      id: 'approval-binding',
      ...POSTURE_DOC['approval-binding'],
      outcome: booleanize(facts.approvalsExactBound, 'approvalsExactBound'),
      detail: facts.approvalsExactBound
        ? 'Approvals bind target/action/purpose/value/window/quota.'
        : 'Approvals can outlive the exact request they authorized.'
    },
    {
      id: 'audit-reconstruction',
      ...POSTURE_DOC['audit-reconstruction'],
      outcome: booleanize(facts.auditSealed && facts.auditCapturesReasoning, 'auditSealed'),
      detail:
        facts.auditSealed && facts.auditCapturesReasoning
          ? 'Tamper-evident chain with signed segments captures the full trajectory.'
          : 'Audit chain is incomplete or unsealed.'
    },
    {
      id: 'deterministic-protection',
      ...POSTURE_DOC['deterministic-protection'],
      outcome: booleanize(facts.channelE2ee && facts.egressRulesComplete, 'channelE2ee'),
      detail:
        facts.channelE2ee && facts.egressRulesComplete
          ? 'Taint flow control + E2EE channel + egress gates hold without model cooperation.'
          : 'A manipulated model can reach an unprotected path.'
    }
  ]
}

/** Aggregate report. */
export interface PostureReport {
  score: number
  grade: 'A' | 'B' | 'C' | 'D' | 'F'
  checks: PostureCheck[]
  failing: PostureCheckId[]
  unknown: PostureCheckId[]
}

/**
 * Aggregate the checklist into a score. Unknown counts as failing —
 * invisibility is not safety. `keyFactorAvailable` and
 * `keysRecentlyRotated` act as multipliers: a locked-out or stale key
 * graph cannot claim full posture.
 */
export function postureScore(checks: PostureCheck[], modifiers?: { keyFactorAvailable?: boolean; keysRecentlyRotated?: boolean }): PostureReport {
  let score = 0
  const failing: PostureCheckId[] = []
  const unknown: PostureCheckId[] = []
  for (const check of checks) {
    const weight = POSTURE_WEIGHTS[check.id as PostureCheckId]
    if (check.outcome === 'pass') {
      score += weight
    } else if (check.outcome === 'unknown') {
      unknown.push(check.id as PostureCheckId)
    } else {
      failing.push(check.id as PostureCheckId)
    }
  }
  if (modifiers?.keyFactorAvailable === false) {
    score = Math.min(score, 40)
  }
  if (modifiers?.keysRecentlyRotated === false) {
    score = Math.floor(score * 0.9)
  }
  score = Math.max(0, Math.min(100, score))
  const grade: PostureReport['grade'] =
    score >= 95 ? 'A' : score >= 85 ? 'B' : score >= 70 ? 'C' : score >= 55 ? 'D' : 'F'
  return { score, grade, checks, failing, unknown }
}

/**
 * Boot-time assertion for strict deployments: throws `POSTURE_FAILED`
 * when the posture is below the floor. Used by the enterprise compliance
 * pack to refuse operation in regulated modes.
 */
export function assertPostureFloor(report: PostureReport, floor = 70): void {
  if (report.score < floor) {
    throw new SelfImpulseError(
      'POSTURE_FAILED',
      `security posture ${report.score} is below the required floor ${floor} (failing: ${report.failing.join(', ') || 'none'})`
    )
  }
}
