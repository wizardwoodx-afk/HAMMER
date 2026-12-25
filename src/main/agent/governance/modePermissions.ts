import { isAbsolute, normalize, resolve, relative } from 'node:path'
import type { TaskMode } from '@shared/types'
import { engineCapabilities, engineForMode, type EngineId } from '@shared/engines'

/**
 * Backend-enforced mode permission evaluator for Home and Work.
 *
 * - Home presets: `ask_always` | `smart_auto` | `trusted`
 * - Work  presets: `read_only`  | `approve_writes` | `scoped_autonomy` | `full_autonomy`
 *
 * Security invariants:
 *   1. Explicit `deny` rules ALWAYS win over `allow` rules.
 *   2. Workspace path jail rejects traversal (`..`) or escapes outside `workspaceRoot`.
 *   3. Untrusted/injected tool requests (`provenance: 'untrusted'`) cannot self-escalate
 *      or modify permission configuration.
 */

export type CoThinkPreset = 'ask_always' | 'smart_auto' | 'trusted'
export type CoWorkPreset = 'read_only' | 'approve_writes' | 'scoped_autonomy' | 'full_autonomy'
export type ModePermissionPreset = CoThinkPreset | CoWorkPreset

export type ActionRisk = 'SAFE' | 'CAUTION' | 'DANGEROUS'
export type ActionKind = 'read' | 'write' | 'exec' | 'network' | 'config_permission'

export interface PolicyRule {
  tool: string
  targetPattern?: string
  verdict: 'allow' | 'ask' | 'deny'
}

export interface ActionEvaluationInput {
  /** Compatibility spelling. Ignored when `engineId` is present. */
  mode?: TaskMode
  /** The engine whose governance posture applies (the authority). */
  engineId?: EngineId
  preset: ModePermissionPreset
  actionKind: ActionKind
  toolName: string
  target?: string
  workspaceRoot?: string
  provenance?: 'user' | 'local' | 'untrusted'
  rules?: readonly PolicyRule[]
}

export interface ActionEvaluationResult {
  verdict: 'allow' | 'ask' | 'deny'
  risk: ActionRisk
  reason: string
}

function classifyRisk(kind: ActionKind): ActionRisk {
  if (kind === 'read') return 'SAFE'
  if (kind === 'write' || kind === 'network') return 'CAUTION'
  return 'DANGEROUS'
}

function isInsideWorkspace(target: string, workspaceRoot: string): boolean {
  const rootAbs = resolve(workspaceRoot)
  const targetAbs = isAbsolute(target) ? normalize(target) : resolve(rootAbs, target)
  const rel = relative(rootAbs, targetAbs)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function globMatches(pattern: string | undefined, value: string): boolean {
  if (!pattern || pattern === '*') return true
  const regexSrc = pattern
    .split('*')
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s\\S]*')
  return new RegExp(`^${regexSrc}$`, 'i').test(value)
}

export function evaluateModeAction(input: ActionEvaluationInput): ActionEvaluationResult {
  const risk = classifyRisk(input.actionKind)
  const target = input.target ?? ''

  // Invariant 1: Agent/model can NEVER edit permission config, especially from untrusted content.
  if (input.actionKind === 'config_permission') {
    return {
      verdict: 'deny',
      risk: 'DANGEROUS',
      reason: 'Permission configuration is immutable to the agent runtime.'
    }
  }

  // Invariant 2: Untrusted content (prompt-injection vector) cannot trigger CAUTION/DANGEROUS actions autonomously.
  if (input.provenance === 'untrusted' && input.actionKind !== 'read') {
    return {
      verdict: 'deny',
      risk,
      reason: 'Untrusted external content cannot trigger mutating, network, or shell actions.'
    }
  }

  // Invariant 3: Workspace path jail for file reads/writes when workspaceRoot is supplied.
  if (
    (input.actionKind === 'read' || input.actionKind === 'write') &&
    input.workspaceRoot &&
    target &&
    !isInsideWorkspace(target, input.workspaceRoot)
  ) {
    return {
      verdict: 'deny',
      risk: 'DANGEROUS',
      reason: `Path traversal blocked: "${target}" escapes workspace "${input.workspaceRoot}".`
    }
  }

  // Invariant 4: Explicit rules — DENY always beats ASK and ALLOW.
  const matchingRules = (input.rules ?? []).filter(
    (r) => (r.tool === '*' || r.tool === input.toolName) && globMatches(r.targetPattern, target)
  )
  if (matchingRules.some((r) => r.verdict === 'deny')) {
    return {
      verdict: 'deny',
      risk,
      reason: `Blocked by explicit deny rule on ${input.toolName}.`
    }
  }
  if (matchingRules.some((r) => r.verdict === 'ask')) {
    return {
      verdict: 'ask',
      risk,
      reason: `Approval required by explicit ask rule on ${input.toolName}.`
    }
  }

  // Invariant 5: engine preset enforcement. An engine that can touch the real
  // machine (workspace or shell) gets the enterprise preset ladder; one that
  // cannot gets the personal ladder. The old mode is only a spelling for it.
  const engineId = input.engineId ?? engineForMode(input.mode)
  if (engineCapabilities(engineId).workspace) {
    if (input.preset === 'read_only') {
      return input.actionKind === 'read'
        ? { verdict: 'allow', risk, reason: 'Work read_only allows reads.' }
        : { verdict: 'deny', risk, reason: `Work read_only blocks ${input.actionKind} actions.` }
    }
    if (input.preset === 'approve_writes') {
      return input.actionKind === 'read'
        ? { verdict: 'allow', risk, reason: 'Work approve_writes allows reads.' }
        : { verdict: 'ask', risk, reason: `Work approve_writes requires approval for ${input.actionKind}.` }
    }
    if (input.preset === 'scoped_autonomy') {
      if (input.actionKind === 'exec') {
        return { verdict: 'ask', risk, reason: 'Work scoped_autonomy gates shell execution.' }
      }
      return { verdict: 'allow', risk, reason: `Work scoped_autonomy allows ${input.actionKind} inside scope.` }
    }
    // full_autonomy still respects deny rules, path jail, and config immutability above.
    return { verdict: 'allow', risk, reason: 'Work full_autonomy allows governed action.' }
  }

  // Home presets
  if (input.preset === 'ask_always') {
    return input.actionKind === 'read'
      ? { verdict: 'allow', risk, reason: 'Home ask_always allows reads.' }
      : { verdict: 'ask', risk, reason: `Home ask_always requires approval for ${input.actionKind}.` }
  }
  if (input.preset === 'smart_auto') {
    return input.actionKind === 'exec'
      ? { verdict: 'ask', risk, reason: 'Home smart_auto gates shell execution.' }
      : { verdict: 'allow', risk, reason: `Home smart_auto allows ${input.actionKind}.` }
  }

  return { verdict: 'allow', risk, reason: 'Home trusted allows governed action.' }
}
