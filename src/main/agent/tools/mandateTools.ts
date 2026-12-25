import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'
import type { Mandate, RoleCard } from '../../services/mandateStore'

/**
 * mandate — the agent's door onto the mandate store
 * (services/mandateStore.ts, reached through the shared singleton in
 * services/agentSystems.ts).
 *
 * A human issues a root mandate to a lead agent: the tools/resources it
 * may touch (scope), its daily spend/step limits and expiry, the
 * approval tier per risk class, and whether it may delegate. A mandate
 * may be delegated only when the parent allows delegation, and
 * sub-delegation may only narrow: child tool/resource patterns must be
 * covered by the parent's, the child must keep covering every parent
 * forbidden pattern, limits and expiry may only shrink, and approval
 * tiers may only become stricter. Omitted child fields inherit the
 * parent values. `chain` resolves an agent's active mandate back to
 * its root issuer; `check` answers, fail-closed, whether one intended
 * action fits the governing mandate; `record_usage` books real
 * steps/spend against it (recording first, then reporting a breach).
 * Role cards bundle an agent's tools, resources, forbidden patterns,
 * budget, approval tier, data classes, and undo policy.
 *
 * The shared instance is imported lazily inside execute() from the
 * wiring module to keep this registry out of startup import cycles.
 */

const AgentId = z.string().trim().min(1).max(200)
const MandateId = z.string().trim().min(1).max(200)
const ToolName = z.string().trim().min(1).max(200)

const ApprovalTier = z.enum([
  'auto',
  'auto_notify',
  'approve_if_over_threshold',
  'approve_exact_action'
])

const ApprovalTiers = z.object({
  R0: ApprovalTier.optional(),
  R1: ApprovalTier.optional(),
  R2: ApprovalTier.optional(),
  R3: ApprovalTier.optional()
})

const Delegation = z.object({
  allowed: z.boolean().optional(),
  maxDepth: z.number().int().min(0).max(100).optional()
})

const Scope = z.object({
  tools: z.array(ToolName).max(50).optional(),
  resources: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
  forbidden: z.array(z.string().trim().min(1).max(500)).max(50).optional()
})

const Limits = z.object({
  spendUsdPerDay: z.number().nonnegative().max(1_000_000_000).optional(),
  maxStepsPerTask: z.number().int().min(0).max(1_000_000_000).optional(),
  expiresAt: z.string().trim().min(1).max(100).optional()
})

const SpendUsd = z.number().nonnegative().max(1_000_000_000)

/** One mandate as a single summary line. */
function renderMandate(mandate: Mandate): string {
  return (
    `${mandate.id} — agent=${mandate.issuedTo} issuer=${mandate.issuedBy}` +
    ` depth=${mandate.depth}` +
    `${mandate.parentMandateId ? ` parent=${mandate.parentMandateId}` : ''}` +
    `${mandate.revokedAt ? ` REVOKED ${mandate.revokedAt}` : ''}` +
    ` expires=${mandate.limits.expiresAt}` +
    ` delegation=${mandate.delegation.allowed ? `allowed (maxDepth ${mandate.delegation.maxDepth})` : 'not allowed'}` +
    ` tools=[${mandate.scope.tools.join(', ')}]` +
    ` usage=${mandate.usage.steps} step(s), $${mandate.usage.spendUsd} (${mandate.usage.date})`
  )
}

/** One role card as a single summary line. */
function renderRoleCard(card: RoleCard): string {
  return (
    `${card.agentId} — tier=${card.approvalTier} undo=${card.undoPolicy}` +
    ` tools=[${card.tools.join(', ')}]` +
    `${card.budgetUsdPerDay !== undefined ? ` $/day=${card.budgetUsdPerDay}` : ''}` +
    `${card.maxStepsPerTask !== undefined ? ` maxSteps=${card.maxStepsPerTask}` : ''}` +
    ` data=[${card.dataClasses.join(', ')}] updated=${card.updatedAt}`
  )
}

export const mandateTool = defineTool({
  name: 'mandate',
  title: 'Mandate Store',
  description:
    'Human-issued mandates and role cards. A root mandate bounds a lead agent: scope (tool/resource patterns, forbidden patterns), limits (spendUsdPerDay, maxStepsPerTask, expiresAt — expiry is required to issue), approval tiers per risk class R0–R3, and delegation settings. Actions: issue (create a root mandate: issuedBy names the issuer, issuedTo the agent), delegate (hand a mandate on to a sub-agent), get, list_for (every mandate issued to one agent, newest first), revoke, chain (resolve an agent\'s active mandate back through its parents to the root issuer), check (fail-closed: would this tool/resource/estimated spend fit the agent\'s active mandate?), record_usage (book real steps/spend against the active mandate; an over-limit usage is recorded first, then reported as an error), role_upsert / role_get / role_list (one role card per agent: tools, resources, forbidden, budget, approval tier, data classes, undo policy). Delegation is NARROW-ONLY, plainly: a child mandate may only narrow its parent — every child tool/resource pattern must be covered by a parent pattern, the child must keep covering every parent forbidden pattern, spend/step limits and expiry may only shrink, approval tiers may only become stricter, and the parent must allow delegation in the first place. Omitted child fields inherit the parent values unchanged. There is no way to widen a mandate by delegating it; issue a fresh root mandate for more.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('issue'),
      issuedBy: AgentId,
      issuedTo: AgentId,
      scope: Scope,
      limits: Limits.extend({
        expiresAt: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('Required, parseable date-time in the future (the mandate expiry).')
      }),
      approvalTiers: ApprovalTiers.optional(),
      delegation: Delegation.optional()
    }),
    z.object({
      action: z.literal('delegate'),
      parentMandateId: MandateId,
      issuedTo: AgentId,
      scope: Scope.optional()
        .describe('Must narrow (never widen) the parent scope. Omit to inherit the parent scope unchanged.'),
      limits: Limits.optional()
        .describe('May only shrink the parent limits/expiry. Omit to inherit the parent limits unchanged.'),
      approvalTiers: ApprovalTiers.optional()
        .describe('May only become stricter than the parent tiers. Omit to inherit them unchanged.'),
      delegation: Delegation.optional()
    }),
    z.object({ action: z.literal('get'), mandateId: MandateId }),
    z.object({ action: z.literal('list_for'), agentId: AgentId }),
    z.object({ action: z.literal('revoke'), mandateId: MandateId }),
    z.object({ action: z.literal('chain'), agentId: AgentId }),
    z.object({
      action: z.literal('check'),
      agentId: AgentId,
      tool: ToolName,
      resource: z.string().max(500).optional(),
      estimatedSpendUsd: SpendUsd.optional()
    }),
    z.object({
      action: z.literal('record_usage'),
      agentId: AgentId,
      steps: z.number().int().min(0).max(1_000_000_000).optional(),
      spendUsd: SpendUsd.optional()
    }),
    z.object({
      action: z.literal('role_upsert'),
      agentId: AgentId,
      tools: z.array(ToolName).max(50).optional(),
      resources: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
      forbidden: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
      budgetUsdPerDay: SpendUsd.optional(),
      maxStepsPerTask: z.number().int().min(0).max(1_000_000_000).optional(),
      approvalTier: ApprovalTier,
      dataClasses: z.enum(['S0', 'S1', 'S2', 'S3']).array().max(4).optional(),
      undoPolicy: z.enum(['auto', 'notify', 'approve'])
    }),
    z.object({ action: z.literal('role_get'), agentId: AgentId }),
    z.object({ action: z.literal('role_list') })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { mandateStore } = await import('../../services/agentSystems')
      switch (args.action) {
        case 'issue': {
          const mandate = await mandateStore.issueMandate({
            issuedBy: args.issuedBy,
            issuedTo: args.issuedTo,
            scope: args.scope,
            limits: args.limits,
            ...(args.approvalTiers ? { approvalTiers: args.approvalTiers } : {}),
            ...(args.delegation ? { delegation: args.delegation } : {})
          })
          return {
            content: [
              `Issued mandate ${mandate.id} to ${mandate.issuedTo} (expires ${mandate.limits.expiresAt}).`,
              renderMandate(mandate),
              'Delegation from this mandate is narrow-only and happens only if delegation.allowed was set: a delegate may narrow scope/limits and tighten tiers, never widen them.'
            ].join('\n')
          }
        }
        case 'delegate': {
          const mandate = await mandateStore.delegateMandate({
            parentMandateId: args.parentMandateId,
            issuedTo: args.issuedTo,
            ...(args.scope ? { scope: args.scope } : {}),
            ...(args.limits ? { limits: args.limits } : {}),
            ...(args.approvalTiers ? { approvalTiers: args.approvalTiers } : {}),
            ...(args.delegation ? { delegation: args.delegation } : {})
          })
          return {
            content: [
              `Delegated mandate ${mandate.id} to ${mandate.issuedTo} from parent ${args.parentMandateId}.`,
              renderMandate(mandate),
              'Delegation is narrow-only: this mandate carries no wider scope, no higher limits, no later expiry, and no looser approval tier than its parent.'
            ].join('\n')
          }
        }
        case 'get': {
          const mandate = await mandateStore.getMandate(args.mandateId)
          if (!mandate) return { content: `No mandate with id ${args.mandateId}.` }
          return { content: `${renderMandate(mandate)}\n${JSON.stringify(mandate, null, 2)}` }
        }
        case 'list_for': {
          const mandates = await mandateStore.listMandatesFor(args.agentId)
          if (!mandates.length) return { content: `No mandates issued to agent ${args.agentId}.` }
          return { content: mandates.map(renderMandate).join('\n') }
        }
        case 'revoke': {
          const mandate = await mandateStore.revokeMandate(args.mandateId)
          return { content: `Revoked mandate ${args.mandateId}.\n${renderMandate(mandate)}` }
        }
        case 'chain': {
          const resolved = await mandateStore.resolveChain(args.agentId)
          if (!resolved) return { content: `No active mandate (hence no chain) for agent ${args.agentId}.` }
          return {
            content: [
              `Chain for ${args.agentId} (governing mandate ${resolved.mandateId}):`,
              ...resolved.chain.map((entry) => `- ${entry}`)
            ].join('\n')
          }
        }
        case 'check': {
          const verdict = await mandateStore.checkAction({
            agentId: args.agentId,
            tool: args.tool,
            ...(args.resource ? { resource: args.resource } : {}),
            ...(args.estimatedSpendUsd !== undefined
              ? { estimatedSpendUsd: args.estimatedSpendUsd }
              : {})
          })
          return {
            content:
              `${verdict.allowed ? 'ALLOWED' : 'DENIED'} ${args.tool} for ${args.agentId}: ${verdict.reason}` +
              (verdict.mandateId ? ` (mandate ${verdict.mandateId})` : '')
          }
        }
        case 'record_usage': {
          const updated = await mandateStore.recordUsage(args.agentId, {
            ...(args.steps !== undefined ? { steps: args.steps } : {}),
            ...(args.spendUsd !== undefined ? { spendUsd: args.spendUsd } : {})
          })
          return {
            content:
              `Recorded usage for ${args.agentId} (steps=${args.steps ?? 0}, spendUsd=${args.spendUsd ?? 0}).\n` +
              renderMandate(updated)
          }
        }
        case 'role_upsert': {
          const card = await mandateStore.upsertRoleCard({
            agentId: args.agentId,
            tools: args.tools ?? [],
            resources: args.resources ?? [],
            forbidden: args.forbidden ?? [],
            ...(args.budgetUsdPerDay !== undefined ? { budgetUsdPerDay: args.budgetUsdPerDay } : {}),
            ...(args.maxStepsPerTask !== undefined ? { maxStepsPerTask: args.maxStepsPerTask } : {}),
            approvalTier: args.approvalTier,
            dataClasses: args.dataClasses ? [...args.dataClasses] : [],
            undoPolicy: args.undoPolicy
          })
          return { content: `Role card saved for ${card.agentId}.\n${renderRoleCard(card)}` }
        }
        case 'role_get': {
          const card = await mandateStore.getRoleCard(args.agentId)
          if (!card) return { content: `No role card for agent ${args.agentId}.` }
          return { content: `${renderRoleCard(card)}\n${JSON.stringify(card, null, 2)}` }
        }
        case 'role_list': {
          const cards = await mandateStore.listRoleCards()
          if (!cards.length) return { content: 'No role cards stored.' }
          return { content: cards.map(renderRoleCard).join('\n') }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'issue':
        return `Issue mandate to agent ${args.issuedTo}`
      case 'delegate':
        return `Delegate mandate ${args.parentMandateId} to agent ${args.issuedTo} (narrow-only)`
      case 'revoke':
        return `Revoke mandate ${args.mandateId}`
      case 'check':
        return `Check mandate allows ${args.tool} for agent ${args.agentId}`
      case 'record_usage':
        return `Record usage for agent ${args.agentId}`
      case 'role_upsert':
        return `Save role card for agent ${args.agentId}`
      default:
        return `Mandate ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const mandateTools: AgentTool[] = [mandateTool]
