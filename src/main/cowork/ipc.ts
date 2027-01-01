import { z } from 'zod'
import { handleValidated, Schemas } from '../ipcValidate'
import { IPC } from '@shared/ipc'
import { coworkService } from './service'
import { coworkStore } from './store'
import { compileObligations, rehearse, compareCandidates, INJECTABLE } from './signatures'
import type { CoworkCase } from '@shared/cowork'

/**
 * The Work IPC surface.
 *
 * Every channel validates its input at the boundary, and the ones that can
 * change something go through the authority layer first. Nothing here accepts
 * a path as an authority or trusts the renderer to have checked anything.
 */

const CaseInputSchema = z.object({
  id: z.string().min(1).max(200)
})

const CreateCaseSchema = z.object({
  goal: z.string().min(1).max(4000),
  constraints: z.array(z.string().max(500)).max(20).optional(),
  successCriteria: z.array(z.string().max(500)).max(20).optional(),
  ownerId: z.string().min(1).max(200),
  workspaceId: z.string().min(1).max(200),
  organizationId: z.string().max(200).optional(),
  policyVersion: z.string().min(1).max(100),
  admissionKind: z.enum(['request', 'opportunity', 'context-only']).default('request'),
  authenticated: z.boolean().default(true),
  origin: z.string().max(200).default('renderer'),
  folders: z.array(z.string().max(4096)).max(20).optional(),
  providerId: z.string().max(200).optional(),
  model: z.string().max(300).optional(),
  mandateMinutes: z.number().int().min(1).max(1440).optional()
})

const StartCaseSchema = z.object({
  caseId: z.string().min(1).max(200),
  principalId: z.string().min(1).max(200),
  prompt: z.string().min(1).max(20_000)
})

const CancelCaseSchema = z.object({
  caseId: z.string().min(1).max(200),
  principalId: z.string().min(1).max(200),
  reason: z.string().min(1).max(500)
})

const EvidenceSchema = z.object({
  caseId: z.string().min(1).max(200),
  kind: z.enum(['artifact', 'read-back', 'approval', 'policy', 'log']),
  label: z.string().min(1).max(300),
  reference: z.string().max(2000),
  status: z.enum(['verified', 'inferred', 'unavailable', 'unknown']),
  source: z.string().max(300).optional(),
  criterionId: z.string().max(200).optional()
})

const PassportSchema = z.object({
  caseId: z.string().min(1).max(200),
  principalId: z.string().min(1).max(200),
  role: z.string().max(100).optional()
})

const CompileSchema = z.object({
  sourceId: z.string().min(1).max(200),
  sourceVersion: z.string().min(1).max(100),
  title: z.string().min(1).max(300),
  text: z.string().min(1).max(200_000)
})

const RehearseSchema = z.object({
  workflowId: z.string().min(1).max(200),
  candidate: z.object({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    stepIds: z.array(z.string().max(200)).max(200),
    extraSteps: z.array(z.string().max(200)).max(50)
  }),
  failure: z.enum(INJECTABLE as [string, ...string[]])
})

const ActivateWorkflowSchema = z.object({
  workflowId: z.string().min(1).max(200),
  principalId: z.string().min(1).max(200)
})

export function registerCoworkIpc(): void {
  handleValidated(IPC.coworkListCases, Schemas.noArg, async () => coworkService.listQueue())

  handleValidated(IPC.coworkGetCase, CaseInputSchema, async (_event, input) =>
    coworkService.getCase(input.id)
  )

  handleValidated(IPC.coworkCreateCase, CreateCaseSchema, async (_event, input) => {
    const record = await coworkService.createCase({
      goal: input.goal,
      constraints: input.constraints,
      successCriteria: input.successCriteria,
      ownerId: input.ownerId,
      context: {
        id: `cowork-context-${input.workspaceId}`,
        mode: 'co-work',
        principalId: input.ownerId,
        workspaceId: input.workspaceId,
        organizationId: input.organizationId,
        policyVersion: input.policyVersion
      },
      admission: {
        kind: input.admissionKind,
        authenticated: input.authenticated,
        origin: input.origin
      },
      folders: input.folders,
      providerId: input.providerId,
      model: input.model,
      mandateMinutes: input.mandateMinutes
    })
    return record
  })

  handleValidated(IPC.coworkStartCase, StartCaseSchema, async (_event, input) => {
    const record = await coworkService.startCase({
      caseId: input.caseId,
      principalId: input.principalId,
      prompt: input.prompt
    })
    return record
  })

  handleValidated(IPC.coworkCancelCase, CancelCaseSchema, async (_event, input) =>
    coworkService.cancelCase(input.caseId, input.principalId, input.reason)
  )

  handleValidated(IPC.coworkVerifyCase, CaseInputSchema, async (_event, input) =>
    coworkService.verifyCase(input.id)
  )

  handleValidated(IPC.coworkRecordEvidence, EvidenceSchema, async (_event, input) =>
    coworkService.recordEvidence(input)
  )

  handleValidated(IPC.coworkBuildPassport, PassportSchema, async (_event, input) => {
    const built = await coworkService.buildPassportFor(input.caseId, {
      principalId: input.principalId,
      role: input.role
    })
    return built
  })

  handleValidated(IPC.coworkCompile, CompileSchema, async (_event, input) => {
    const { workflow } = compileObligations({
      id: input.sourceId,
      version: input.sourceVersion,
      title: input.title,
      text: input.text
    })
    await coworkStore.putWorkflow(workflow)
    return workflow
  })

  handleValidated(IPC.coworkListWorkflows, Schemas.noArg, async () => coworkStore.listWorkflows())

  handleValidated(IPC.coworkActivateWorkflow, ActivateWorkflowSchema, async (_event, input) => {
    const workflows = await coworkStore.listWorkflows()
    const workflow = workflows.find((item) => item.id === input.workflowId)
    if (!workflow) throw new Error('That workflow no longer exists.')
    /* A workflow with an unresolved ambiguity may not be activated: that is the
       whole point of compiling it with citations. */
    if (workflow.ambiguities.length > 0) {
      throw new Error(
        `This workflow has ${workflow.ambiguities.length} unresolved ambiguity${
          workflow.ambiguities.length === 1 ? '' : 'ies'
        } and cannot be activated.`
      )
    }
    const active: typeof workflow = { ...workflow, status: 'active' }
    await coworkStore.putWorkflow(active)
    return active
  })

  handleValidated(IPC.coworkRehearse, RehearseSchema, async (_event, input) => {
    const workflows = await coworkStore.listWorkflows()
    const workflow = workflows.find((item) => item.id === input.workflowId)
    if (!workflow) throw new Error('That workflow no longer exists.')
    const run = rehearse({
      workflow,
      candidate: input.candidate,
      failure: input.failure as Parameters<typeof rehearse>[0]['failure'],
      now: new Date().toISOString()
    })
    return compareCandidates([run])
  })
}

export type CoworkCaseRecord = CoworkCase
