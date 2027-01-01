import { exec } from 'node:child_process'
import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'
import type { SkillCommandRunner } from '../../services/skillLearning'

/**
 * skill_learning — the agent's door onto learning procedures from completed
 * conversations, with human approval, immutable versioning, rollback, and
 * recorded evaluations.
 *
 * Nothing learned here becomes a trusted skill by itself: a conversation
 * (or a finished task, via the runtime's finish seam) lands as a PENDING
 * proposal that a named person approves or rejects within 30 minutes.
 * Approval appends a new immutable version (v1, v2, …); rollback appends a
 * new version copied from the chosen prior one — history is never
 * rewritten. Every save and approval passes a deterministic security scan
 * (literal secrets, pipe-to-shell, destructive instructions, hidden
 * override patterns); high-severity findings block it.
 *
 * Evaluations run the skill's declared checks and record a pass/fail
 * verdict pinned to the exact version evaluated. Command checks execute
 * through the runner supplied here — the service itself never spawns.
 *
 * The shared service singleton comes from services/agentSystems, imported
 * lazily inside execute() to keep this registry cycle-free.
 */

const SkillCheck = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('required-steps-present'),
    minSteps: z.number().int().min(0).max(500).optional(),
    requiredTools: z.array(z.string().min(1).max(200)).max(50).optional()
  }),
  z.object({
    kind: z.literal('contains-text'),
    text: z.string().min(1).max(4000),
    caseSensitive: z.boolean().optional()
  }),
  z.object({ kind: z.literal('no-high-severity-scan') }),
  z.object({ kind: z.literal('command'), command: z.string().trim().min(1).max(2000) })
])

const DemonstratedStep = z.object({
  action: z.string().trim().min(1).max(500),
  detail: z.string().max(1000).optional(),
  tool: z.string().max(120).optional()
})

/** The door's real command runner: skill-declared check commands execute
 *  here, bounded in time and output, only when this tool itself runs under
 *  the governed dispatch. The service layer stays spawn-free. */
const skillCommandRunner: SkillCommandRunner = (command, context) =>
  new Promise((resolveRun) => {
    exec(
      command,
      { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.slice(0, 8000)
        if (!error) {
          resolveRun({ exitCode: 0, output })
          return
        }
        const code = typeof error.code === 'number' ? error.code : 1
        resolveRun({
          exitCode: code,
          output: output || `check command for skill ${context.slug} v${context.version} failed (${error.message})`
        })
      }
    )
  })

export const skillLearningTool = defineTool({
  name: 'skill_learning',
  title: 'Skill Learning, Versions & Evals',
  description:
    'Learn reusable skills from conversations and finished work, under human approval. Actions: propose_from_conversation (turns/steps -> a PENDING proposal; never saved as trusted by itself), list_proposals, approve_proposal/reject_proposal (named decider required; 30-minute expiry; high-severity security scan findings block approval), list_skills, list_versions (immutable v1, v2, …), save_revision (append a new version), rollback (append a new version copied from a prior one — history is never rewritten), run_eval (run the skill\'s declared checks, command checks included, and record a verdict pinned to the exact version), latest_eval. Prefer this over inventing a procedure from scratch when the work was already done well once.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('propose_from_conversation'),
      conversationId: z.string().max(200).optional(),
      title: z.string().max(400).optional(),
      scopeId: z.string().max(200).optional().describe('Owning scope: a teammate id, or "local".'),
      name: z.string().trim().min(1).max(200).optional(),
      when: z.string().max(400).optional(),
      turns: z
        .array(
          z.object({
            role: z.enum(['user', 'assistant', 'tool', 'system']),
            content: z.string().max(20000),
            toolName: z.string().max(200).optional()
          })
        )
        .max(500)
        .optional(),
      steps: z
        .array(
          z.object({
            action: z.string().max(500).optional(),
            title: z.string().max(500).optional(),
            detail: z.string().max(2000).optional(),
            tool: z.string().max(200).optional(),
            status: z.string().max(50).optional()
          })
        )
        .max(500)
        .optional(),
      checks: z.array(SkillCheck).max(50).optional()
    }),
    z.object({
      action: z.literal('list_proposals'),
      status: z.enum(['pending', 'approved', 'rejected', 'expired']).optional(),
      scopeId: z.string().max(200).optional()
    }),
    z.object({
      action: z.literal('approve_proposal'),
      id: z.string().min(1).max(200),
      decidedBy: z.string().trim().min(1).max(200).describe('Who is approving, by name. Required and explicit.')
    }),
    z.object({
      action: z.literal('reject_proposal'),
      id: z.string().min(1).max(200),
      decidedBy: z.string().trim().min(1).max(200)
    }),
    z.object({ action: z.literal('list_skills'), scopeId: z.string().max(200).optional() }),
    z.object({ action: z.literal('list_versions'), skillId: z.string().min(1).max(200) }),
    z.object({
      action: z.literal('save_revision'),
      skillId: z.string().min(1).max(200),
      markdown: z.string().max(60000).optional(),
      steps: z.array(DemonstratedStep).min(1).max(200).optional(),
      name: z.string().trim().min(1).max(200).optional(),
      when: z.string().max(400).optional(),
      note: z.string().max(500).optional()
    }),
    z.object({
      action: z.literal('rollback'),
      skillId: z.string().min(1).max(200),
      toVersion: z.number().int().min(1),
      note: z.string().max(500).optional()
    }),
    z.object({
      action: z.literal('run_eval'),
      skillId: z.string().min(1).max(200),
      version: z.number().int().min(1).optional()
    }),
    z.object({ action: z.literal('latest_eval'), skillId: z.string().min(1).max(200) })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { skillLearningService } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'propose_from_conversation': {
          const proposal = await skillLearningService.proposeFromConversation({
            ...(args.conversationId ? { id: args.conversationId } : {}),
            ...(args.title ? { title: args.title } : {}),
            ...(args.scopeId ? { scopeId: args.scopeId } : {}),
            ...(args.name ? { name: args.name } : {}),
            ...(args.when ? { when: args.when } : {}),
            ...(args.turns ? { turns: args.turns } : {}),
            ...(args.steps ? { steps: args.steps } : {}),
            ...(args.checks ? { checks: args.checks } : {})
          })
          if (!proposal) {
            return {
              content:
                'No learnable procedure found in that conversation (fewer than two usable steps). Nothing was proposed.'
            }
          }
          return {
            content:
              `Skill proposal ${proposal.id} ("${proposal.name}") is pending human approval ` +
              `(expires ${proposal.expiresAt}). It becomes a trusted, versioned skill only when a named person approves it.`
          }
        }
        case 'list_proposals': {
          const proposals = await skillLearningService.listProposals({
            ...(args.status ? { status: args.status } : {}),
            ...(args.scopeId ? { scopeId: args.scopeId } : {})
          })
          if (!proposals.length) return { content: 'No skill proposals match.' }
          return {
            content: proposals
              .map((p) => `- ${p.id} [${p.status}] ${p.name} (scope ${p.scopeId}) expires ${p.expiresAt}`)
              .join('\n')
          }
        }
        case 'approve_proposal': {
          const approved = await skillLearningService.approveProposal(args.id, args.decidedBy)
          return {
            content:
              `Proposal approved by ${args.decidedBy}: skill "${approved.skill.name}" saved as version ` +
              `${approved.version.version} (current). Prior versions are immutable.`
          }
        }
        case 'reject_proposal': {
          const proposal = await skillLearningService.rejectProposal(args.id, args.decidedBy)
          return { content: `Proposal ${proposal.id} rejected by ${args.decidedBy}. Nothing was saved.` }
        }
        case 'list_skills': {
          const skills = await skillLearningService.listSkills(args.scopeId)
          if (!skills.length) return { content: 'No learned skills yet.' }
          return {
            content: skills
              .map(
                (s) =>
                  `- ${s.name} (${s.id}) v${s.currentVersion} (scope ${s.scopeId})` +
                  `${s.latestVerdict ? ` latest eval: ${s.latestVerdict}` : ' no eval yet'}`
              )
              .join('\n')
          }
        }
        case 'list_versions': {
          const versions = await skillLearningService.listSkillVersions(args.skillId)
          if (!versions.length) return { content: 'That skill has no versions.' }
          return {
            content: versions
              .map(
                (v) =>
                  `- v${v.version} at ${v.createdAt} (${v.steps.length} steps)` +
                  `${v.restoredFromVersion ? ` restored from v${v.restoredFromVersion}` : ''}` +
                  `${v.note ? ` — ${v.note}` : ''}`
              )
              .join('\n')
          }
        }
        case 'save_revision': {
          const skill = await skillLearningService.saveSkillRevision(args.skillId, {
            ...(args.markdown !== undefined ? { markdown: args.markdown } : {}),
            ...(args.steps ? { steps: args.steps } : {}),
            ...(args.name ? { name: args.name } : {}),
            ...(args.when ? { when: args.when } : {}),
            ...(args.note ? { note: args.note } : {})
          })
          return { content: `Skill "${skill.name}" is now at version ${skill.currentVersion}.` }
        }
        case 'rollback': {
          const skill = await skillLearningService.rollbackSkill(args.skillId, args.toVersion, {
            ...(args.note ? { note: args.note } : {})
          })
          return {
            content: `Rolled back: "${skill.name}" is now version ${skill.currentVersion} (a copy of v${args.toVersion}; history unchanged).`
          }
        }
        case 'run_eval': {
          const run = await skillLearningService.runSkillEval(args.skillId, {
            ...(args.version !== undefined ? { version: args.version } : {}),
            commandRunner: skillCommandRunner
          })
          return {
            content:
              `Eval of ${run.slug} v${run.skillVersion}: ${run.verdict.toUpperCase()} ` +
              `(${run.results.filter((r) => r.pass).length}/${run.results.length} checks passed at ${run.at}).\n` +
              run.results.map((r) => `- [${r.pass ? 'pass' : 'FAIL'}] ${r.label}: ${r.detail}`).join('\n')
          }
        }
        case 'latest_eval': {
          const run = await skillLearningService.latestSkillEval(args.skillId)
          if (!run) return { content: 'No evaluation has run against the current version of that skill yet.' }
          return {
            content:
              `Latest eval of ${run.slug} v${run.skillVersion}: ${run.verdict.toUpperCase()} ` +
              `(${run.results.filter((r) => r.pass).length}/${run.results.length} checks passed at ${run.at}).\n` +
              run.results.map((r) => `- [${r.pass ? 'pass' : 'FAIL'}] ${r.label}: ${r.detail}`).join('\n')
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'propose_from_conversation':
        return 'Propose a skill learned from a conversation (pending approval)'
      case 'approve_proposal':
        return `Approve skill proposal ${args.id}`
      case 'reject_proposal':
        return `Reject skill proposal ${args.id}`
      case 'rollback':
        return `Roll skill ${args.skillId} back to v${args.toVersion} (as a new version)`
      case 'run_eval':
        return `Evaluate skill ${args.skillId}`
      default:
        return `Skill learning ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const skillLearningTools: AgentTool[] = [skillLearningTool]
