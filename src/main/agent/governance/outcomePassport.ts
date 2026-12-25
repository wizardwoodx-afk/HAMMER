import { createHash } from 'node:crypto'
import type { IntentContract, OutcomePassport } from './types'

/**
 * Outcome Passport Builder:
 * Generates a portable, SHA-256 manifest-signed proof-of-work summary at task
 * completion, explicitly separating verified actions from uncertainties.
 */
export function buildOutcomePassport(input: {
  taskId: string
  status: OutcomePassport['status']
  contract: IntentContract
  actions: OutcomePassport['actions']
  policyDecisions: OutcomePassport['policyDecisions']
  artifacts: string[]
  uncertainties?: string[]
}): OutcomePassport {
  const issuedAt = new Date().toISOString()
  const core = {
    taskId: input.taskId,
    status: input.status,
    intentContractId: input.contract.contractId,
    intentContractHash: input.contract.contractHash,
    actions: input.actions,
    policyDecisions: input.policyDecisions,
    artifacts: input.artifacts,
    uncertainties: input.uncertainties ?? [],
    issuedAt
  }

  const manifestHash = createHash('sha256')
    .update(JSON.stringify(core))
    .digest('hex')

  return {
    passportId: `op_${manifestHash.slice(0, 12)}`,
    ...core,
    manifestHash
  }
}
