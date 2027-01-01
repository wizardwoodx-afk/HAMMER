/**
 * SelfImpulse Enterprise Delegation Manager: First-Class Sub-Agent Delegation Contracts.
 * Enforces: Attenuation, Budget Carving, Depth/Fan-out Caps, Clearance Ceilings, and Cascade Kill.
 */

import {
  DelegationContract,
  SelfImpulseDataClass
} from '../../../shared/selfimpulseCowork/contracts'
import { randomUUID } from 'node:crypto'

const DATA_CLASS_ORDER: Record<SelfImpulseDataClass, number> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3
}

export interface ActiveAgentNode {
  runId: string
  parentRunId?: string
  contract: DelegationContract
  status: 'active' | 'completed' | 'cancelled' | 'failed'
  children: string[]
  depth: number
}

export class SelfImpulseDelegationManager {
  private nodes: Map<string, ActiveAgentNode> = new Map()

  public spawnSubAgent(
    parentRunId: string,
    params: Omit<DelegationContract, 'id' | 'parentRunId' | 'expiresAt'> & { ttlMs?: number }
  ): DelegationContract {
    const parent = this.nodes.get(parentRunId)
    if (!parent) {
      throw new Error(`Parent agent run '${parentRunId}' does not exist`)
    }

    if (parent.status !== 'active') {
      throw new Error(`Cannot spawn child under parent with status '${parent.status}'`)
    }

    const currentDepth = parent.depth + 1
    const maxDepth = parent.contract.limits.maxDepth || 3
    const maxChildren = parent.contract.limits.maxChildren || 6

    // 1. Depth Cap Check
    if (currentDepth > maxDepth) {
      throw new Error(`Delegation rejected: Maximum depth of ${maxDepth} exceeded (requested depth ${currentDepth})`)
    }

    // 2. Fan-out Cap Check
    if (parent.children.length >= maxChildren) {
      throw new Error(`Delegation rejected: Maximum child fan-out of ${maxChildren} exceeded for parent '${parentRunId}'`)
    }

    // 3. Clearance Ceiling Check
    if (DATA_CLASS_ORDER[params.dataClearance] > DATA_CLASS_ORDER[parent.contract.dataClearance]) {
      throw new Error(
        `Clearance ceiling violation: Child clearance (${params.dataClearance}) cannot exceed parent clearance (${parent.contract.dataClearance})`
      )
    }

    // 4. Capability Attenuation Check
    for (const childCap of params.capabilities) {
      const parentHasCap = parent.contract.capabilities.some(
        (pCap) =>
          (pCap.resource === '*' || pCap.resource === childCap.resource) &&
          childCap.actions.every((a) => pCap.actions.includes('*') || pCap.actions.includes(a))
      )
      if (!parentHasCap) {
        throw new Error(
          `Capability attenuation violation: Child requested capability '${childCap.resource}' not granted to parent`
        )
      }
    }

    // 5. Budget Carving Check
    if (
      params.budget.maxTokens > parent.contract.budget.maxTokens ||
      params.budget.maxUsd > parent.contract.budget.maxUsd ||
      params.budget.maxToolCalls > parent.contract.budget.maxToolCalls
    ) {
      throw new Error('Budget carving violation: Child budget quota exceeds parent limits')
    }

    const contract: DelegationContract = {
      ...params,
      id: randomUUID(),
      parentRunId,
      expiresAt: new Date(Date.now() + (params.ttlMs || 15 * 60 * 1000)).toISOString()
    }

    const node: ActiveAgentNode = {
      runId: contract.id,
      parentRunId,
      contract,
      status: 'active',
      children: [],
      depth: currentDepth
    }

    this.nodes.set(contract.id, node)
    parent.children.push(contract.id)

    return contract
  }

  public registerRootAgent(
    runId: string,
    initialContract: Omit<DelegationContract, 'id' | 'parentRunId' | 'expiresAt'>
  ): DelegationContract {
    const contract: DelegationContract = {
      ...initialContract,
      id: runId,
      parentRunId: 'system_root',
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    }

    const node: ActiveAgentNode = {
      runId,
      contract,
      status: 'active',
      children: [],
      depth: 0
    }

    this.nodes.set(runId, node)
    return contract
  }

  public cascadeKill(runId: string, _reason: string): string[] {
    const killedRuns: string[] = []
    const traverseAndKill = (targetId: string) => {
      const node = this.nodes.get(targetId)
      if (!node) return
      node.status = 'cancelled'
      killedRuns.push(targetId)
      for (const childId of node.children) {
        traverseAndKill(childId)
      }
    }

    traverseAndKill(runId)
    return killedRuns
  }

  public getNode(runId: string): ActiveAgentNode | undefined {
    return this.nodes.get(runId)
  }

  public getAllNodes(): ActiveAgentNode[] {
    return Array.from(this.nodes.values())
  }
}
