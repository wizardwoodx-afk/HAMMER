import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { handleValidated, Schemas } from '../../ipcValidate'
import { controlPlaneService, controlPlaneDirectory } from './index'

const IdSchema = z.string().min(1).max(200)

export function registerControlPlaneIpc(): void {
  handleValidated(IPC.controlPlaneStatus, Schemas.noArg, () => ({
    directory: controlPlaneDirectory(),
    ready: true
  }))

  handleValidated(
    IPC.controlPlaneOpenInstallation,
    z.object({
      id: IdSchema.optional(),
      name: z.string().min(1).max(200),
      ownerPrincipalId: IdSchema.optional()
    }),
    async (_event, input) => controlPlaneService().openInstallation(input)
  )

  handleValidated(
    IPC.controlPlaneListNamespaces,
    z.object({ installationId: IdSchema, principalId: IdSchema }),
    async (_event, input) =>
      controlPlaneService().listNamespaces(input.installationId, input.principalId)
  )

  handleValidated(
    IPC.controlPlaneCreateNamespace,
    z.object({
      installationId: IdSchema,
      principalId: IdSchema,
      name: z.string().min(1).max(200),
      description: z.string().max(1000).optional()
    }),
    async (_event, input) =>
      controlPlaneService().createNamespace(input.installationId, {
        principalId: input.principalId,
        name: input.name,
        description: input.description
      })
  )

  handleValidated(
    IPC.controlPlaneListAgents,
    z.object({ installationId: IdSchema, namespaceId: IdSchema, principalId: IdSchema }),
    async (_event, input) =>
      controlPlaneService().listDeployments(
        input.installationId,
        input.namespaceId,
        input.principalId
      )
  )

  handleValidated(
    IPC.controlPlaneDefineAgent,
    z.object({
      installationId: IdSchema,
      namespaceId: IdSchema,
      principalId: IdSchema,
      name: z.string().min(1).max(200),
      spec: z.record(z.string(), z.unknown())
    }),
    async (_event, input) =>
      controlPlaneService().defineAgent(
        input.installationId,
        input.namespaceId,
        input.principalId,
        { name: input.name, spec: input.spec }
      )
  )

  handleValidated(
    IPC.controlPlaneDeployRevision,
    z.object({
      installationId: IdSchema,
      namespaceId: IdSchema,
      principalId: IdSchema,
      agentId: IdSchema,
      revisionId: IdSchema,
      driver: z.string().min(1).max(100).optional()
    }),
    async (_event, input) =>
      controlPlaneService().deployRevision(
        input.installationId,
        input.namespaceId,
        input.principalId,
        {
          agentId: input.agentId,
          revisionId: input.revisionId,
          driver: input.driver as 'local' | 'kubernetes' | 'ssh' | undefined
        }
      )
  )

  handleValidated(
    IPC.controlPlaneRollbackRevision,
    z.object({
      installationId: IdSchema,
      namespaceId: IdSchema,
      principalId: IdSchema,
      agentId: IdSchema,
      targetRevisionId: IdSchema
    }),
    async (_event, input) =>
      controlPlaneService().rollbackRevision(
        input.installationId,
        input.namespaceId,
        input.principalId,
        {
          agentId: input.agentId,
          targetRevisionId: input.targetRevisionId
        }
      )
  )

  handleValidated(
    IPC.controlPlaneListAudit,
    z.object({
      installationId: IdSchema,
      namespaceId: IdSchema,
      principalId: IdSchema,
      limit: z.number().int().positive().max(500).optional()
    }),
    async (_event, input) =>
      controlPlaneService().listAudit(
        input.installationId,
        input.namespaceId,
        input.principalId,
        input.limit
      )
  )
}
