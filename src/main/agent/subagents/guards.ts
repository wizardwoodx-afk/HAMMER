import { z } from 'zod'
import type { EngineId } from '@shared/engines'
import type { SubagentStaffRole, TokenUsage } from '@shared/types'
import { SUBAGENT_ROLE_IDS } from './roles'

/**
 * Handoff guards — the caps the router enforces rather than prompts for.
 *
 * A sub-agent handoff used to be free text in and free text out, with the
 * limits living in prose: the runner's prompt said a sub-agent "cannot
 * delegate further", and nothing stopped a caller from delegating anyway.
 * These guards make each limit a check in code, at the one door every
 * delegation passes through (`SubagentRunner.run`).
 */

/**
 * How deep a delegation chain may go, as data rather than as prose.
 *
 * `maxDepth` is the deepest handoff generation the door admits: 0 means only
 * the main agent delegates and every sub-agent is a leaf (the app's
 * long-standing rule), 1 lets a sub-agent's own children hand off once more,
 * and so on. The default keeps the leaf-only behaviour; a deployment that
 * wants bounded nesting builds its ledger with a different policy instead of
 * editing a constant.
 */
export interface DelegationDepthPolicy {
  readonly maxDepth: number
}

/** The policy the app runs with: leaf-only delegation. */
export const DEFAULT_DELEGATION_POLICY: DelegationDepthPolicy = Object.freeze({ maxDepth: 0 })

/**
 * The default policy's cap, kept for callers that only need the number. It is
 * 0: a sub-agent is a leaf, so no handoff issued from inside one is admitted
 * under the default policy. A caller cannot widen the default by passing a
 * depth; only an explicitly constructed policy can.
 */
export const MAX_DELEGATION_DEPTH = DEFAULT_DELEGATION_POLICY.maxDepth

/**
 * The deepest handoff generation each engine admits, as data.
 *
 * The bounds follow each engine's own definition instead of one shared guess:
 *
 * - `work` declares `orchestration: { mode: 'team', teamAllowed: true }` and
 *   runs the workspace, shell and hands-off capabilities, so multi-agent
 *   execution is part of what the engine is for. A work coworker may build a
 *   worker, that worker may build one helper, and the helper may build one
 *   more (depth 2). Past that the chain is refused: nesting is a tool for
 *   splitting context, not an unbounded tree.
 * - `personal` declares `orchestration: { mode: 'single', teamAllowed: false }`
 *   and has neither workspace nor shell. A personal coworker still makes its
 *   own one handoff (depth 0 is the root's handoff), but a worker it builds is
 *   a leaf: no generation below it may spawn (depth 0 cap). Keeping fewer
 *   copies of personal data in flight is the stricter, private default.
 *
 * A caller that names no engine keeps the leaf-only default: the engine is
 * the authority that widens delegation, so an unnamed engine never does.
 */
export const DELEGATION_DEPTH_BY_ENGINE: Readonly<Record<EngineId, number>> = Object.freeze({
  personal: 0,
  work: 2
})

/**
 * Live children one parent may hold under each engine. The Work engine's team
 * orchestration keeps the company default of four; the single-agent Personal
 * engine holds a parent to two. The company-wide live cap is separate and
 * applies to every engine.
 */
export const DELEGATION_FANOUT_BY_ENGINE: Readonly<Record<EngineId, number>> = Object.freeze({
  personal: 2,
  work: 4
})

/** The widest engine depth. A switchboard ledger defaults its outer cap here. */
export const MAX_ENGINE_DELEGATION_DEPTH = DELEGATION_DEPTH_BY_ENGINE.work

/** The depth cap for one engine, or the leaf-only default when none is named. */
export function delegationDepthForEngine(engineId: EngineId | undefined): number {
  if (engineId === undefined) return DEFAULT_DELEGATION_POLICY.maxDepth
  return DELEGATION_DEPTH_BY_ENGINE[engineId] ?? DEFAULT_DELEGATION_POLICY.maxDepth
}

/** The fan-out cap for one engine, clamped by an outer (company) cap. */
export function delegationFanoutForEngine(
  engineId: EngineId | undefined,
  outerCap: number
): number {
  if (engineId === undefined) return outerCap
  const engineCap = DELEGATION_FANOUT_BY_ENGINE[engineId]
  return engineCap === undefined ? outerCap : Math.min(outerCap, engineCap)
}

/** The depth policy one engine runs under, as the guards' own data type. */
export function delegationPolicyForEngine(engineId: EngineId | undefined): DelegationDepthPolicy {
  return Object.freeze({ maxDepth: delegationDepthForEngine(engineId) })
}

/**
 * Tool families that carry the engine data boundary itself: the vault, the
 * credential proxy, secured memory and portable memory. A spawned sub-agent is
 * a copy of its parent's work in a fresh lane, never a second holder of a
 * vault, so no mandate may name one. This is what keeps a Work child out of
 * the Personal vault (and the reverse) even when its parent could reach one.
 */
export const BOUNDARY_TOOL_NAMES: readonly string[] = [
  'secure_memory',
  'credential_proxy',
  'portable_memory'
]
export const BOUNDARY_TOOL_PREFIXES: readonly string[] = ['vault_']

/** The mandate tools that would cross the engine data boundary, if any. */
export function boundaryToolRefusals(tools: readonly string[]): string[] {
  return tools.filter(
    (tool) =>
      BOUNDARY_TOOL_NAMES.includes(tool) ||
      BOUNDARY_TOOL_PREFIXES.some((prefix) => tool.startsWith(prefix))
  )
}

/** How many times the same handoff may repeat before it counts as a loop. */
export const MAX_CYCLE_ITERATIONS = 3
/** Cumulative tokens one task may spend across every delegation it makes. */
export const DEFAULT_SPEND_CAP_TOKENS = 400_000

export type HandoffGuardCode =
  | 'handoff/invalid'
  | 'handoff/nesting'
  | 'handoff/depth-cap'
  | 'handoff/cycle'
  | 'handoff/spend-cap'

/** A refusal the router raises. Carries a code so callers branch on it, not on prose. */
export class HandoffGuardError extends Error {
  readonly code: HandoffGuardCode

  constructor(code: HandoffGuardCode, message: string) {
    super(message)
    this.name = 'HandoffGuardError'
    this.code = code
  }
}

/**
 * The typed handoff request. A caller that passes free text where a contract
 * is required fails here, at the door, instead of reaching the model.
 */
export const SubagentHandoffSchema = z
  .object({
    taskId: z.string().min(1),
    role: z.enum(SUBAGENT_ROLE_IDS),
    instruction: z.string().trim().min(1).max(8000),
    depth: z.number().int().min(0).default(0),
    parentRunId: z.string().min(1).nullable().default(null)
  })
  .strict()

export type SubagentHandoff = z.infer<typeof SubagentHandoffSchema>

/** The typed report that comes back. Free text is converted into this or refused. */
export const SubagentReportSchema = z
  .object({
    summary: z.string().min(1).max(2000),
    findings: z.array(z.string().min(1).max(2000)).max(8),
    artifacts: z.array(z.string().min(1)).max(50).default([])
  })
  .strict()

export type SubagentReport = z.infer<typeof SubagentReportSchema>

/** Validate a handoff, or refuse it with a typed error. */
export function parseHandoff(value: unknown): SubagentHandoff {
  const parsed = SubagentHandoffSchema.safeParse(value)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'handoff'}: ${issue.message}`)
      .join('; ')
    throw new HandoffGuardError(
      'handoff/invalid',
      `The handoff did not match the typed contract (${detail}).`
    )
  }
  return parsed.data
}

/** Validate a report, or refuse it with a typed error. */
export function parseReport(value: unknown): SubagentReport {
  const parsed = SubagentReportSchema.safeParse(value)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'report'}: ${issue.message}`)
      .join('; ')
    throw new HandoffGuardError(
      'handoff/invalid',
      `The sub-agent report did not match the typed contract (${detail}).`
    )
  }
  return parsed.data
}

/** Two handoffs are the same handoff when the role and the instruction match. */
export function handoffFingerprint(handoff: Pick<SubagentHandoff, 'role' | 'instruction'>): string {
  return `${handoff.role}:${handoff.instruction.trim().replace(/\s+/g, ' ').toLowerCase()}`
}

interface TaskLedger {
  /** Fingerprints of every handoff this task has issued, in order. */
  readonly chain: string[]
  /** Tokens this task has spent across every delegation. */
  spent: number
}

/**
 * The per-task ledger the guards read. It is the state the caps are enforced
 * against: a cycle is a repeat in `chain`, a spend breach is `spent`.
 */
export class HandoffLedger {
  private readonly byTask = new Map<string, TaskLedger>()
  /** The depth policy this ledger enforces (leaf-only unless one was given). */
  readonly policy: DelegationDepthPolicy

  constructor(
    private readonly spendCapTokens: number = DEFAULT_SPEND_CAP_TOKENS,
    policy: DelegationDepthPolicy = DEFAULT_DELEGATION_POLICY
  ) {
    const requested = policy?.maxDepth
    this.policy = {
      maxDepth:
        typeof requested === 'number' && Number.isInteger(requested) && requested >= 0
          ? requested
          : DEFAULT_DELEGATION_POLICY.maxDepth
    }
  }

  private ledgerFor(taskId: string): TaskLedger {
    const existing = this.byTask.get(taskId)
    if (existing !== undefined) return existing
    const created: TaskLedger = { chain: [], spent: 0 }
    this.byTask.set(taskId, created)
    return created
  }

  /**
   * Admit one handoff, or refuse it. Refusal happens before any provider call,
   * so a refused handoff costs nothing.
   */
  admit(handoff: SubagentHandoff): void {
    const maxDepth = this.policy.maxDepth
    // At the default policy a handoff issued by a run is refused before the
    // depth check so the reason names the real problem, not just a number.
    if (handoff.parentRunId !== null && maxDepth === 0) {
      throw new HandoffGuardError(
        'handoff/nesting',
        `Run ${handoff.parentRunId} tried to issue a handoff; a sub-agent is a leaf and never delegates.`
      )
    }
    if (handoff.depth > maxDepth) {
      throw new HandoffGuardError(
        'handoff/depth-cap',
        `Delegation depth ${handoff.depth} exceeds the cap of ${maxDepth}${
          maxDepth === 0 ? ': only the main agent delegates' : ''
        }.`
      )
    }
    const ledger = this.ledgerFor(handoff.taskId)
    if (ledger.spent >= this.spendCapTokens) {
      throw new HandoffGuardError(
        'handoff/spend-cap',
        `This task has spent ${ledger.spent} tokens, at or over its cap of ${this.spendCapTokens}.`
      )
    }
    const fingerprint = handoffFingerprint(handoff)
    const repeats = ledger.chain.filter((entry) => entry === fingerprint).length
    // The loop is broken at the third iteration: two repeats are a retry, a
    // third identical handoff is a cycle.
    if (repeats + 1 >= MAX_CYCLE_ITERATIONS) {
      throw new HandoffGuardError(
        'handoff/cycle',
        `This handoff has already been issued ${repeats} times; the ${MAX_CYCLE_ITERATIONS}rd identical handoff is a loop.`
      )
    }
    ledger.chain.push(fingerprint)
  }

  /**
   * Charge one delegation's usage against the task's cap. A breach throws, and
   * the ledger stays breached so no further handoff is admitted for the task.
   */
  charge(taskId: string, usage: TokenUsage | undefined): void {
    if (usage === undefined) return
    const ledger = this.ledgerFor(taskId)
    ledger.spent += usage.total
    if (ledger.spent > this.spendCapTokens) {
      throw new HandoffGuardError(
        'handoff/spend-cap',
        `This task has spent ${ledger.spent} tokens, over its cap of ${this.spendCapTokens}.`
      )
    }
  }

  /** Tokens charged to a task so far. */
  spent(taskId: string): number {
    return this.byTask.get(taskId)?.spent ?? 0
  }

  /** How many times a task has issued one handoff. */
  repeats(taskId: string, handoff: Pick<SubagentHandoff, 'role' | 'instruction'>): number {
    const fingerprint = handoffFingerprint(handoff)
    return (this.byTask.get(taskId)?.chain ?? []).filter((entry) => entry === fingerprint).length
  }

  /** Drop a task's ledger when the task is archived or deleted. */
  forget(taskId: string): void {
    this.byTask.delete(taskId)
  }

  clear(): void {
    this.byTask.clear()
  }
}

/** The role values the handoff contract accepts, for callers that build one. */
export const HANDOFF_ROLES: readonly SubagentStaffRole[] = SUBAGENT_ROLE_IDS
