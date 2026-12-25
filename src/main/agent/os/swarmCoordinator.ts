import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { CanonicalSwarmState, VaultMode } from '@shared/osContracts'

export interface SpecialistAgentSpec {
  id: string
  nhId: string
  role: string
  allowedTools: readonly string[]
}

export const SPECIALIST_ROSTER: readonly SpecialistAgentSpec[] = [
  { id: 'boundary_triage_scout', nhId: 'nhi:scout:01', role: 'Boundary & Triage Scout', allowedTools: ['triage.classify'] },
  { id: 'clarity_architecture_framer', nhId: 'nhi:framer:02', role: 'Clarity & Thought-Architecture Framer', allowedTools: ['clarity.frame'] },
  { id: 'divergent_lateral_strategist', nhId: 'nhi:strategist:03', role: 'Divergent & Lateral Strategist', allowedTools: ['strategy.diverge'] },
  { id: 'convergent_evidence_analyst', nhId: 'nhi:analyst:04', role: 'Convergent Evidence Analyst', allowedTools: ['evidence.score'] },
  { id: 'adversarial_debias_critic', nhId: 'nhi:critic:05', role: 'Adversarial Debiasing Critic', allowedTools: ['critic.debias'] },
  { id: 'world_model_simulator', nhId: 'nhi:sim:06', role: 'Pre-Action World-Model Simulator', allowedTools: ['world.simulate'] },
  { id: 'code_rpc_operator', nhId: 'nhi:rpc:07', role: 'Code & RPC Operator', allowedTools: ['code.execute_rpc'] },
  { id: 'ghost_desktop_operator', nhId: 'nhi:ghost:08', role: 'Ghost Browser & Desktop Operator', allowedTools: ['browser.act', 'desktop.act'] },
  { id: 'a2a_external_diplomat', nhId: 'nhi:a2a:09', role: 'A2A External Diplomat & Commerce Agent', allowedTools: ['a2a.handoff', 'commerce.mandate'] },
  { id: 'sleep_time_consolidator', nhId: 'nhi:sleep:10', role: 'Sleep-Time Consolidator & Skill Architect', allowedTools: ['memory.consolidate', 'skill.distill'] },
]

export const HandoffPayloadSchema = z.object({
  schemaId: z.string().min(1).max(128),
  summary: z.string().min(1).max(2000),
  evidenceRefs: z.array(z.string().min(1).max(256)).max(50).default([]),
  structuredData: z.record(z.string().max(128), z.unknown()).refine(
    (obj) =>
      !Object.prototype.hasOwnProperty.call(obj, '__proto__') &&
      !Object.prototype.hasOwnProperty.call(obj, 'constructor') &&
      !Object.prototype.hasOwnProperty.call(obj, 'prototype') &&
      JSON.stringify(obj).length <= 32_768,
    { message: 'structuredData exceeds size limit or contains forbidden keys' }
  ),
})

export type TypedHandoffPayload = z.infer<typeof HandoffPayloadSchema>

export class SwarmCoordinator {
  private readonly state: CanonicalSwarmState
  private readonly roster = new Map<string, SpecialistAgentSpec>()

  constructor(options: {
    swarmId?: string
    vault: VaultMode
    maxDepth?: number
    budgetCapUsd?: number
    tokenCap?: number
  }) {
    const budgetCapUsd = options.budgetCapUsd ?? 5.0
    const tokenCap = options.tokenCap ?? 100_000
    if (!Number.isFinite(budgetCapUsd) || budgetCapUsd <= 0) throw new Error('Invalid budgetCapUsd')
    if (!Number.isFinite(tokenCap) || tokenCap <= 0) throw new Error('Invalid tokenCap')
    this.state = {
      swarmId: options.swarmId ?? randomUUID(),
      vault: options.vault,
      authoritativeVersion: 1,
      delegationDepth: 0,
      maxDepth: Math.min(3, Math.max(1, options.maxDepth ?? 3)),
      handoffHistory: [],
      proposals: [],
      spentUsd: 0,
      budgetCapUsd,
      spentTokens: 0,
      tokenCap,
    }
    for (const spec of SPECIALIST_ROSTER) this.roster.set(spec.id, spec)
  }

  getState(): Readonly<CanonicalSwarmState> {
    return structuredClone(this.state)
  }

  getSpecialist(id: string): SpecialistAgentSpec | undefined {
    return this.roster.get(id)
  }

  handoff(
    fromAgent: string,
    toAgent: string,
    rawPayload: unknown,
    cost: { usd?: number; tokens?: number } = {}
  ): { ok: boolean; reason?: string; version: number } {
    if (fromAgent === toAgent) {
      return { ok: false, reason: `Self-handoff rejected for ${fromAgent}`, version: this.state.authoritativeVersion }
    }
    if (!this.roster.has(fromAgent) || !this.roster.has(toAgent)) {
      return { ok: false, reason: `Unknown specialist agent in handoff ${fromAgent} -> ${toAgent}`, version: this.state.authoritativeVersion }
    }
    const parsed = HandoffPayloadSchema.safeParse(rawPayload)
    if (!parsed.success) {
      return { ok: false, reason: `Typed handoff validation failed: ${parsed.error.message}`, version: this.state.authoritativeVersion }
    }
    const nextDepth = this.state.delegationDepth + 1
    if (nextDepth > this.state.maxDepth) {
      return { ok: false, reason: `Max delegation depth (${this.state.maxDepth}) exceeded`, version: this.state.authoritativeVersion }
    }
    const usd = cost.usd ?? 0
    const tokens = cost.tokens ?? 0
    if (!Number.isFinite(usd) || usd < 0 || !Number.isFinite(tokens) || tokens < 0) {
      return { ok: false, reason: 'Invalid negative or non-finite handoff cost', version: this.state.authoritativeVersion }
    }
    const nextUsd = this.state.spentUsd + usd
    const nextTokens = this.state.spentTokens + tokens
    if (nextUsd > this.state.budgetCapUsd || nextTokens > this.state.tokenCap) {
      return { ok: false, reason: 'Swarm spend/token circuit breaker tripped', version: this.state.authoritativeVersion }
    }

    const last = this.state.handoffHistory.at(-1)
    if (last && last.from === toAgent && last.to === fromAgent) {
      return { ok: false, reason: `Cycle/deadlock detected: ${fromAgent} <-> ${toAgent}`, version: this.state.authoritativeVersion }
    }
    const edgeCount = this.state.handoffHistory.filter((h) => h.from === fromAgent && h.to === toAgent).length
    if (edgeCount >= 2) {
      return { ok: false, reason: `Cycle/deadlock detected on edge ${fromAgent} -> ${toAgent}`, version: this.state.authoritativeVersion }
    }

    const digest = createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex')
    this.state.delegationDepth = nextDepth
    this.state.spentUsd = nextUsd
    this.state.spentTokens = nextTokens
    this.state.authoritativeVersion += 1
    this.state.handoffHistory.push({
      from: fromAgent,
      to: toAgent,
      schemaId: parsed.data.schemaId,
      digest,
      at: new Date().toISOString(),
    })
    return { ok: true, version: this.state.authoritativeVersion }
  }

  submitProposal(authorId: string, expectedVersion: number, artifact: unknown): { ok: boolean; proposalId?: string; reason?: string } {
    const spec = this.roster.get(authorId)
    if (!spec) return { ok: false, reason: `Unknown specialist ${authorId}` }
    if (expectedVersion !== this.state.authoritativeVersion) {
      return { ok: false, reason: `Stale canonical version ${expectedVersion} !== ${this.state.authoritativeVersion}` }
    }
    const serialized = JSON.stringify(artifact)
    if (!serialized || serialized.length > 65_536) {
      return { ok: false, reason: 'Proposal artifact empty or exceeds 64KB limit' }
    }
    const proposalId = randomUUID()
    this.state.proposals.push({
      id: proposalId,
      authorNhId: spec.nhId,
      status: 'pending',
      artifact: JSON.parse(serialized),
    })
    this.state.authoritativeVersion += 1
    return { ok: true, proposalId }
  }

  resolveProposal(proposalId: string, status: 'accepted' | 'rejected', expectedVersion: number): boolean {
    if (expectedVersion !== this.state.authoritativeVersion) return false
    const p = this.state.proposals.find((x) => x.id === proposalId && x.status === 'pending')
    if (!p) return false
    p.status = status
    this.state.authoritativeVersion += 1
    return true
  }
}
