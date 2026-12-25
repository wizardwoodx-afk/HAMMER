import { createHash } from 'node:crypto'
import { classifyToolAction } from './policyEngine'
import type { PreflightSimulation } from './types'

/**
 * Digital Twin Preflight Simulator:
 * Computes blast-radius, reversibility, and risk signals for a proposed tool
 * call before any live side effect runs.
 */
export function simulateToolPreflight(
  toolName: string,
  args: Record<string, unknown>
): PreflightSimulation {
  const actionClass = classifyToolAction(toolName)
  const affectedTargets: string[] = []
  const riskSignals: string[] = []

  for (const key of ['path', 'file', 'filePath', 'target', 'destination', 'to', 'from', 'dir', 'url']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim()) {
      affectedTargets.push(val.trim())
    }
  }
  if (typeof args.command === 'string' && args.command.trim()) {
    affectedTargets.push(args.command.trim().slice(0, 120))
  }

  let blastRadiusScore = 5
  let reversible = true
  let predictedEffect = `Read-only ${actionClass} inspection.`

  if (actionClass === 'write') {
    blastRadiusScore = 30
    predictedEffect = `Modifies ${affectedTargets.length || 1} local target(s).`
  } else if (actionClass === 'network') {
    blastRadiusScore = 20
    predictedEffect = 'Queries external or network resource.'
  } else if (actionClass === 'execute') {
    blastRadiusScore = 65
    reversible = false
    predictedEffect = 'Executes system/shell command with potential side effects.'
    riskSignals.push('Shell execution cannot be automatically rolled back.')
  } else if (actionClass === 'delete') {
    blastRadiusScore = 85
    reversible = false
    predictedEffect = `Deletes ${affectedTargets.join(', ') || 'target'}.`
    riskSignals.push('Destructive deletion is irreversible.')
  } else if (actionClass === 'external_send') {
    blastRadiusScore = 80
    reversible = false
    predictedEffect = 'Dispatches external communication or mutation.'
    riskSignals.push('External side effect cannot be recalled after dispatch.')
  }

  const previewHash = createHash('sha256')
    .update(JSON.stringify({ toolName, actionClass, affectedTargets, blastRadiusScore }))
    .digest('hex')

  return {
    previewHash,
    toolName,
    actionClass,
    affectedTargets,
    predictedEffect,
    blastRadiusScore,
    reversible,
    riskSignals
  }
}
