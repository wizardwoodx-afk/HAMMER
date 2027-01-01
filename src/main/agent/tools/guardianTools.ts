import { z } from 'zod'
import { defineTool, toolResultError } from './types'

/**
 * Guardian mechanism tools — the agent-facing doors onto the five
 * safety services wired in services/agentSystems.ts:
 *
 * - rewind_guard: every action classified before it runs (read-only /
 *   reversible / compensable / irreversible). Reversible actions run
 *   with a snapshot target; irreversible ones wait for a human through
 *   the normal approval gate. plan_revert turns a task timeline into
 *   an honest rollback plan — restore, compensate, or "cannot undo".
 * - agent_authority: per-agent identity (owner, purpose, scoped
 *   permissions), short-lived intent grants, a human approval queue,
 *   and per-agent + global kill switches checked before dispatch.
 * - portable_memory: the local memory engine's facts exported as an
 *   open, model-neutral bundle (NDJSON + checksummed manifest) and
 *   imported back with validation, deduplication, and honest
 *   `import` provenance — memory the person owns across any model.
 * - sensitivity_route: a local classifier tiers text S0–S3 and decides
 *   whether inference may leave the device. S3 (credentials, financial,
 *   regulated) never leaves; S2 leaves only redacted; every decision
 *   is ledgered with counts only, never content.
 * - flight_record: the tamper-evident run timeline (hash-chained,
 *   exportable for auditors, independently verifiable offline) plus
 *   per-run cost guards with hard ceilings on steps, time, tokens,
 *   and spend.
 *
 * Services are imported lazily inside execute() from the shared wiring
 * module to keep this registry out of startup import cycles. No stored
 * secret is ever returned by any action here.
 */

const ToolName = z.string().trim().min(1).max(200)

export const rewindGuardTool = defineTool({
  name: 'rewind_guard',
  title: 'Rewind Guard',
  description:
    'Classifies agent actions by reversibility BEFORE they run: read-only runs freely, reversible writes run with a snapshot target, compensable actions name their compensation, irreversible actions (send/post/pay/delete/shell) wait for a human. Actions: classify (check one tool call), record (classify + append to a task timeline), timeline (read a task timeline), plan_revert (honest rollback plan in reverse order: restore snapshot, run compensation, or cannot-undo), register_compensation (teach a tool its inverse). The runtime records every dispatch through this guard automatically.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('classify'),
      tool: ToolName,
      args: z.record(z.string(), z.unknown()).optional(),
      sideEffect: z.string().max(50).optional(),
      risk: z.string().max(50).optional()
    }),
    z.object({
      action: z.literal('record'),
      taskId: z.string().min(1).max(200),
      tool: ToolName,
      args: z.record(z.string(), z.unknown()).optional(),
      sideEffect: z.string().max(50).optional(),
      risk: z.string().max(50).optional(),
      note: z.string().max(500).optional()
    }),
    z.object({ action: z.literal('timeline'), taskId: z.string().min(1).max(200) }),
    z.object({
      action: z.literal('plan_revert'),
      taskId: z.string().min(1).max(200),
      uptoSeq: z.number().int().nonnegative().optional()
    }),
    z.object({
      action: z.literal('register_compensation'),
      toolPattern: z.string().trim().min(1).max(200),
      compensationTool: ToolName,
      description: z.string().trim().min(1).max(500)
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { rewindGuard } = await import('../../services/agentSystems')
      switch (args.action) {
        case 'classify': {
          const c = rewindGuard.classify({ tool: args.tool, args: args.args, sideEffect: args.sideEffect, risk: args.risk })
          return {
            content: [
              `${c.tool}: ${c.reversibility} (gate: ${c.gate})`,
              c.reason,
              c.snapshotTarget ? `Snapshot target: ${c.snapshotTarget}` : null,
              c.compensationTool ? `Compensation: ${c.compensationTool}` : null
            ]
              .filter(Boolean)
              .join('\n')
          }
        }
        case 'record': {
          const record = rewindGuard.record(
            args.taskId,
            { tool: args.tool, args: args.args, sideEffect: args.sideEffect, risk: args.risk },
            args.note
          )
          return { content: `Recorded #${record.seq} for ${record.tool}: ${record.reversibility} (gate: ${record.gate}).` }
        }
        case 'timeline': {
          const timeline = rewindGuard.timeline(args.taskId)
          if (!timeline.length) return { content: `No rewind records for task ${args.taskId}.` }
          return {
            content: timeline
              .map((r) => `#${r.seq} ${r.tool} — ${r.reversibility} (gate: ${r.gate}) at ${r.at}`)
              .join('\n')
          }
        }
        case 'plan_revert': {
          const steps = rewindGuard.planRevert(args.taskId, args.uptoSeq)
          if (!steps.length) return { content: `Nothing to revert for task ${args.taskId} (no recorded state-changing actions).` }
          return {
            content: [
              `Rollback plan for ${args.taskId} (newest first):`,
              ...steps.map((s) => `#${s.seq} ${s.tool}: ${s.action} — ${s.detail}`)
            ].join('\n')
          }
        }
        case 'register_compensation':
          rewindGuard.registerCompensation(args.toolPattern, args.compensationTool, args.description)
          return { content: `Registered compensation: ${args.toolPattern} → ${args.compensationTool}. ${args.description}` }
      }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

export const agentAuthorityTool = defineTool({
  name: 'agent_authority',
  title: 'Agent Authority',
  description:
    'Per-agent identity + intent-based approval + kill switches. Every registered agent has an owner, a purpose, and scoped tool permissions (least privilege: nothing allowed until scoped). Actions: register_agent, list_agents, check (allow/deny/require_approval for one intended call — high-stakes tools always step up to a human), grant_intent (short-lived task-scoped grant naming the tools/resources one intent may touch), revoke_agent (per-agent kill switch), kill_switch / clear_kill_switch (global emergency stop, checked before every dispatch), approvals (list the pending human queue), decide_approval (approve once — one-use, 5 minutes — or deny). Unregistered agents are untouched by checks; once registered, every call is evaluated.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('register_agent'),
      id: z.string().trim().min(1).max(200),
      label: z.string().max(200).optional(),
      owner: z.string().trim().min(1).max(200),
      purpose: z.string().trim().min(1).max(1000),
      scopes: z.array(z.string().min(1).max(200)).max(50).optional(),
      denies: z.array(z.string().min(1).max(200)).max(50).optional(),
      ttlMs: z.number().int().min(1000).max(31_536_000_000).optional()
    }),
    z.object({ action: z.literal('list_agents') }),
    z.object({
      action: z.literal('check'),
      agentId: z.string().min(1).max(200),
      tool: ToolName,
      resource: z.string().max(500).optional(),
      intentId: z.string().max(200).optional(),
      intentText: z.string().max(1000).optional()
    }),
    z.object({
      action: z.literal('grant_intent'),
      agentId: z.string().min(1).max(200),
      intent: z.string().trim().min(1).max(1000),
      tools: z.array(z.string().min(1).max(200)).min(1).max(50),
      resources: z.array(z.string().min(1).max(500)).max(50).optional(),
      grantedBy: z.string().trim().min(1).max(200),
      ttlMs: z.number().int().min(1000).max(86_400_000).optional()
    }),
    z.object({ action: z.literal('revoke_agent'), agentId: z.string().min(1).max(200), reason: z.string().trim().min(1).max(500) }),
    z.object({ action: z.literal('kill_switch'), reason: z.string().trim().min(1).max(500) }),
    z.object({ action: z.literal('clear_kill_switch'), by: z.string().trim().min(1).max(200) }),
    z.object({ action: z.literal('approvals') }),
    z.object({
      action: z.literal('decide_approval'),
      approvalId: z.string().min(1).max(200),
      approved: z.boolean(),
      approver: z.string().trim().min(1).max(200)
    }),
    z.object({ action: z.literal('snapshot') })
  ]),
  sideEffect: 'write',
  risk: 'high',
  approval: 'always',
  execute: async (args) => {
    try {
      const { agentAuthority } = await import('../../services/agentSystems')
      switch (args.action) {
        case 'register_agent': {
          const identity = agentAuthority.registerAgent({
            id: args.id,
            label: args.label,
            owner: args.owner,
            purpose: args.purpose,
            scopes: args.scopes,
            denies: args.denies,
            ttlMs: args.ttlMs
          })
          return {
            content: `Registered agent ${identity.id} (owner: ${identity.owner}). Scopes: ${identity.scopes.length ? identity.scopes.join(', ') : '(none — nothing allowed until scoped)'}. Purpose: ${identity.purpose}`
          }
        }
        case 'list_agents': {
          const agents = agentAuthority.listAgents()
          if (!agents.length) return { content: 'No agents registered in the authority registry.' }
          return {
            content: agents
              .map(
                (a) =>
                  `${a.id} (${a.label}) — owner ${a.owner}${a.revoked ? ' · REVOKED' : ''}${a.expiresAt ? ` · expires ${a.expiresAt}` : ''} · scopes: ${a.scopes.join(', ') || '(none)'}`
              )
              .join('\n')
          }
        }
        case 'check': {
          const decision = agentAuthority.check({
            agentId: args.agentId,
            tool: args.tool,
            resource: args.resource,
            intentId: args.intentId,
            intentText: args.intentText
          })
          return {
            content: `${decision.verdict.toUpperCase()} ${args.tool} for ${args.agentId}: ${decision.reason}` +
              (decision.approvalId ? ` Approval queued: ${decision.approvalId}` : '')
          }
        }
        case 'grant_intent': {
          const grant = agentAuthority.grantIntent(args.agentId, {
            intent: args.intent,
            tools: args.tools,
            resources: args.resources,
            grantedBy: args.grantedBy,
            ttlMs: args.ttlMs
          })
          return {
            content: `Intent grant ${grant.id} for ${grant.agentId} until ${grant.expiresAt}: "${grant.intent}" may use ${grant.tools.join(', ')}.`
          }
        }
        case 'revoke_agent': {
          const identity = agentAuthority.revokeAgent(args.agentId, args.reason)
          return { content: `Agent ${identity.id} revoked: ${args.reason}. Its intent grants are revoked; future checks deny.` }
        }
        case 'kill_switch':
          agentAuthority.killSwitch(args.reason)
          return { content: `GLOBAL KILL SWITCH ACTIVE: ${args.reason}. Every agent check now denies.` }
        case 'clear_kill_switch':
          agentAuthority.clearKillSwitch(args.by)
          return { content: `Kill switch cleared by ${args.by}. Agent checks resume normal evaluation.` }
        case 'approvals': {
          const pending = agentAuthority.listPendingApprovals()
          if (!pending.length) return { content: 'No pending approvals.' }
          return {
            content: pending
              .map((p) => `${p.id}: ${p.agentId} wants ${p.tool}${p.resource ? ` on ${p.resource}` : ''} (requested ${p.requestedAt}, expires ${p.expiresAt})`)
              .join('\n')
          }
        }
        case 'decide_approval': {
          const decided = agentAuthority.decideApproval(args.approvalId, args.approved, args.approver)
          return {
            content: args.approved
              ? `Approved ${decided.id}: ${decided.agentId} may run ${decided.tool} once within 5 minutes.`
              : `Denied ${decided.id}: ${decided.agentId} may not run ${decided.tool}.`
          }
        }
        case 'snapshot': {
          const snapshot = agentAuthority.activitySnapshot()
          return {
            content: JSON.stringify(snapshot, null, 2)
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

export const portableMemoryTool = defineTool({
  name: 'portable_memory',
  title: 'Portable Memory',
  description:
    'Export/import the local memory engine as an open, model-neutral bundle (NDJSON records + checksummed manifest) that any model or tool can read — memory on this machine, portable across models, never locked in. Actions: export (serialize one vault, or both when explicitly asked), import (parse + validate + dedupe a bundle text; checksum mismatches import NOTHING; accepted records land as import-provenance facts in the chosen vault), verify (check a bundle text without importing: counts, duplicates, rejections). Vaults stay isolated: import/export touch exactly the vault named.',
  schema: z.discriminatedUnion('action', [
    z.object({ action: z.literal('export'), vault: z.enum(['personal', 'work', 'both']).optional() }),
    z.object({
      action: z.literal('import'),
      text: z.string().min(1).max(5_000_000),
      vault: z.enum(['personal', 'work']).optional()
    }),
    z.object({ action: z.literal('verify'), text: z.string().min(1).max(5_000_000) })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { exportBundle, serializeBundle, parseBundle, verifyBundle, toMemoryCandidates } =
        await import('../../services/portableMemory')
      const { memoryEngine } = await import('../../services/memoryEngine/engine')
      switch (args.action) {
        case 'export': {
          const vaults = args.vault === 'both' ? (['personal', 'work'] as const) : [args.vault ?? memoryEngine.activeVault()]
          let facts: Awaited<ReturnType<typeof memoryEngine.stateFor>>['facts'] = []
          let observations: Awaited<ReturnType<typeof memoryEngine.stateFor>>['observations'] = []
          for (const vault of vaults) {
            const state = await memoryEngine.stateFor(vault)
            facts = [...facts, ...state.facts]
            observations = [...observations, ...state.observations]
          }
          const bundle = exportBundle({ facts, observations })
          const serialized = serializeBundle(bundle)
          return {
            content: [
              `Portable memory bundle: ${bundle.manifest.recordCount} record(s), checksum ${bundle.manifest.checksum.slice(0, 16)}…, vaults: ${vaults.join(' + ')}.`,
              'Save the bundle below anywhere; any model or tool can import it back.',
              serialized
            ].join('\n')
          }
        }
        case 'import': {
          const parsed = parseBundle(args.text)
          if (!parsed.bundle) {
            const first = parsed.rejected[0]
            return {
              content: `Import refused — nothing was imported. ${first ? `Line ${first.index}: ${first.reason}` : 'The bundle did not parse.'}`
            }
          }
          const vault = args.vault ?? memoryEngine.activeVault()
          const candidates = toMemoryCandidates(parsed.accepted).slice(0, 5000)
          const { added, duplicates } = await memoryEngine.retain(candidates, vault)
          return {
            content: [
              `Imported into the ${vault} vault: ${added.length} new fact(s), ${duplicates} duplicate(s) skipped${candidates.length < parsed.accepted.length ? `, ${parsed.accepted.length - candidates.length} over the per-import cap deferred` : ''}.`,
              `Bundle carried ${parsed.accepted.length} accepted record(s), ${parsed.duplicates} internal duplicate(s), ${parsed.rejected.length} rejected line(s).`
            ].join('\n')
          }
        }
        case 'verify': {
          const parsed = parseBundle(args.text)
          if (!parsed.bundle) {
            const first = parsed.rejected[0]
            return {
              content: `INVALID bundle — importing it would refuse. ${first ? `Line ${first.index}: ${first.reason}` : ''}`
            }
          }
          const check = verifyBundle(parsed.bundle)
          return {
            content: [
              `Bundle valid: ${parsed.accepted.length} record(s), ${parsed.duplicates} duplicate(s), ${parsed.rejected.length} rejected line(s).`,
              `Manifest check: ${check.ok ? 'checksum + count verify' : `FAILED — ${check.reason ?? 'unknown'}`}`
            ].join('\n')
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

const SensitivityEffect = z.enum(['simple', 'hard'])

export const sensitivityRouteTool = defineTool({
  name: 'sensitivity_route',
  title: 'Sensitivity Routing',
  description:
    'Sensitivity-aware routing: a LOCAL classifier tiers text (S0 public, S1 internal, S2 sensitive/PII, S3 credentials/financial/regulated) and decides where inference may run. S3 stays on the local model and FAILS CLOSED — if no local model is available it is blocked, never sent to the cloud. S2 goes to the cloud only redacted. Hard reasoning goes to the cloud model (the person\'s own key) only when the tier allows. Actions: assess (tier + categories, counts only), route (the decision + a plain explanation of where the data would go), ledger (the egress record: destination, tier, byte length — never content), summary, clear_ledger.',
  schema: z.discriminatedUnion('action', [
    z.object({ action: z.literal('assess'), text: z.string().max(100_000) }),
    z.object({
      action: z.literal('route'),
      text: z.string().max(100_000),
      localAvailable: z.boolean(),
      cloudAvailable: z.boolean().optional(),
      complexity: SensitivityEffect.optional(),
      redactSensitiveForCloud: z.boolean().optional()
    }),
    z.object({ action: z.literal('ledger') }),
    z.object({ action: z.literal('summary') }),
    z.object({ action: z.literal('clear_ledger') })
  ]),
  sideEffect: 'write',
  risk: 'low',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { sensitivityRouter } = await import('../../services/agentSystems')
      const { assessSensitivity } = await import('../../services/sensitivityRouter')
      switch (args.action) {
        case 'assess': {
          const assessment = assessSensitivity(args.text)
          return {
            content: [
              `Tier ${assessment.tier}${assessment.categories.length ? ` — categories: ${assessment.categories.join(', ')}` : ''}`,
              ...assessment.reasons.map((r) => `- ${r}`)
            ].join('\n')
          }
        }
        case 'route': {
          const decision = sensitivityRouter.decide(
            args.text,
            {
              localAvailable: args.localAvailable,
              cloudAvailable: args.cloudAvailable,
              complexity: args.complexity
            },
            args.redactSensitiveForCloud !== undefined
              ? { redactSensitiveForCloud: args.redactSensitiveForCloud }
              : undefined
          )
          return {
            content: [
              `Route: ${decision.route} → ${decision.destination} (tier ${decision.tier})`,
              decision.explanation,
              'The routed text itself is never stored by the router; only tier, destination, and byte length are ledgered.'
            ].join('\n')
          }
        }
        case 'ledger': {
          const entries = sensitivityRouter.ledger()
          if (!entries.length) return { content: 'Egress ledger is empty.' }
          return {
            content: entries
              .map((e) => `${e.at} — ${e.route} → ${e.destination} (tier ${e.tier}, ${e.bytes} bytes${e.categories.length ? `, categories: ${e.categories.join(', ')}` : ''})`)
              .join('\n')
          }
        }
        case 'summary':
          return { content: JSON.stringify(sensitivityRouter.summary(), null, 2) }
        case 'clear_ledger':
          sensitivityRouter.clearLedger()
          return { content: 'Sensitivity egress ledger cleared.' }
      }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

export const flightRecordTool = defineTool({
  name: 'flight_record',
  title: 'Flight Recorder & Cost Guard',
  description:
    'Every run is sealed into a tamper-evident, hash-chained timeline that powers audit AND rewind, exportable as a bundle an auditor can verify offline. Plus hard per-run cost limits. Actions: status (chain verification + event count + tip), record_event (seal one event), export (the full auditor bundle as JSON), verify_export (verify a bundle text offline — format, chain, tip, count), replay (ordered timeline with its verification state), cost_observe (record spend against a run key and get the verdict), cost_snapshot, cost_reset. Breaches are sticky per run until reset; the runtime enforces the step ceiling at dispatch.',
  schema: z.discriminatedUnion('action', [
    z.object({ action: z.literal('status') }),
    z.object({
      action: z.literal('record_event'),
      kind: z.enum(['run', 'step', 'tool', 'model', 'approval', 'note', 'budget']),
      name: z.string().trim().min(1).max(500),
      detail: z.string().max(2000).optional(),
      costUsd: z.number().nonnegative().optional(),
      tokens: z.number().nonnegative().optional()
    }),
    z.object({ action: z.literal('export') }),
    z.object({ action: z.literal('verify_export'), text: z.string().min(1).max(10_000_000) }),
    z.object({ action: z.literal('replay') }),
    z.object({
      action: z.literal('cost_observe'),
      runKey: z.string().trim().min(1).max(200),
      costUsd: z.number().nonnegative().optional(),
      tokens: z.number().nonnegative().optional(),
      elapsedMs: z.number().nonnegative().optional()
    }),
    z.object({ action: z.literal('cost_snapshot'), runKey: z.string().trim().min(1).max(200) }),
    z.object({ action: z.literal('cost_reset'), runKey: z.string().trim().min(1).max(200) })
  ]),
  sideEffect: 'write',
  risk: 'low',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { flightRecorder, costGuardForRun } = await import('../../services/agentSystems')
      const { FlightRecorder } = await import('../../services/flightRecorder')
      switch (args.action) {
        case 'status': {
          const verification = flightRecorder.verify()
          const bundle = flightRecorder.exportBundle()
          return {
            content: [
              `Flight recorder: ${bundle.eventCount} event(s), chain ${verification.ok ? 'VERIFIED' : `BROKEN at seq ${verification.brokenAtSeq}`}.`,
              `Tip hash: ${bundle.tipHash || '(empty timeline)'}`
            ].join('\n')
          }
        }
        case 'record_event': {
          const record = flightRecorder.record({
            kind: args.kind,
            name: args.name,
            detail: args.detail,
            costUsd: args.costUsd,
            tokens: args.tokens
          })
          return { content: `Sealed event #${record.seq} (${record.kind} ${record.name}) hash ${record.hash.slice(0, 16)}…` }
        }
        case 'export': {
          const bundle = flightRecorder.exportBundle()
          return {
            content: [
              `Flight recorder bundle: ${bundle.eventCount} event(s), verified=${bundle.verified}, tip=${bundle.tipHash.slice(0, 16)}…. Hand this JSON to an auditor; verify_export checks it offline.`,
              JSON.stringify(bundle)
            ].join('\n')
          }
        }
        case 'verify_export': {
          let bundle: unknown
          try {
            bundle = JSON.parse(args.text)
          } catch {
            return { content: 'INVALID export: the text is not JSON.' }
          }
          const result = FlightRecorder.verifyBundle(bundle as Parameters<typeof FlightRecorder.verifyBundle>[0])
          return {
            content: result.ok
              ? 'Export VERIFIED: format, hash chain, tip, and event count all check out.'
              : `Export FAILED verification: ${result.reason ?? 'chain broken'}.`
          }
        }
        case 'replay': {
          const replay = flightRecorder.replay()
          const tail = replay.events.slice(-30)
          return {
            content: [
              `Replay: ${replay.events.length} event(s), verified=${replay.verified}${replay.brokenAtSeq !== undefined ? `, diverges at seq ${replay.brokenAtSeq}` : ''}.`,
              ...(tail.length
                ? [`Last ${tail.length}:`, ...tail.map((e) => `#${e.seq} [${e.kind}] ${e.name} — ${e.status ?? ''} ${e.at}`)]
                : ['(empty timeline)'])
            ].join('\n')
          }
        }
        case 'cost_observe': {
          const verdict = costGuardForRun(args.runKey).observe({
            costUsd: args.costUsd,
            tokens: args.tokens,
            elapsedMs: args.elapsedMs
          })
          return {
            content: verdict.allowed
              ? `Within budget for ${args.runKey}: ${JSON.stringify(verdict.spent)} of ${JSON.stringify(verdict.limits)}.`
              : `BUDGET HALT for ${args.runKey} (${verdict.breach}): ${verdict.reason}`
          }
        }
        case 'cost_snapshot':
          return { content: JSON.stringify(costGuardForRun(args.runKey).snapshot(), null, 2) }
        case 'cost_reset':
          costGuardForRun(args.runKey).reset()
          return { content: `Cost guard reset for ${args.runKey}.` }
      }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

export const guardianTools = [
  rewindGuardTool,
  agentAuthorityTool,
  portableMemoryTool,
  sensitivityRouteTool,
  flightRecordTool
]
