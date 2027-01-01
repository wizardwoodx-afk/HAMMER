/**
 * SelfImpulse Enterprise Model Router: Task, Cost, Latency, and Clearance Routing.
 */

import { SelfImpulseDataClass } from '../../../shared/selfimpulseCowork/contracts'

export interface ModelEndpoint {
  id: string
  provider: 'enterprise_gateway' | 'anthropic' | 'openai' | 'local_ollama'
  modelName: string
  maxClearanceAllowed: SelfImpulseDataClass
  costPer1kTokensUsd: number
  avgLatencyMs: number
  supportsJsonSchema: boolean
}

export const DEFAULT_MODEL_REGISTRY: ModelEndpoint[] = [
  {
    id: 'local-mistral-soc',
    provider: 'local_ollama',
    modelName: 'mistral:instruct',
    maxClearanceAllowed: 'restricted',
    costPer1kTokensUsd: 0.0,
    avgLatencyMs: 120,
    supportsJsonSchema: true
  },
  {
    id: 'enterprise-claude-3-7-sonnet',
    provider: 'anthropic',
    modelName: 'claude-3-7-sonnet-20250219',
    maxClearanceAllowed: 'confidential',
    costPer1kTokensUsd: 0.015,
    avgLatencyMs: 450,
    supportsJsonSchema: true
  },
  {
    id: 'enterprise-gpt-4o',
    provider: 'openai',
    modelName: 'gpt-4o',
    maxClearanceAllowed: 'confidential',
    costPer1kTokensUsd: 0.010,
    avgLatencyMs: 380,
    supportsJsonSchema: true
  },
  {
    id: 'gateway-fast-mini',
    provider: 'enterprise_gateway',
    modelName: 'claude-3-5-haiku',
    maxClearanceAllowed: 'internal',
    costPer1kTokensUsd: 0.002,
    avgLatencyMs: 150,
    supportsJsonSchema: true
  }
]

export class SelfImpulseModelRouter {
  private registry: ModelEndpoint[]

  constructor(customRegistry?: ModelEndpoint[]) {
    this.registry = customRegistry || [...DEFAULT_MODEL_REGISTRY]
  }

  public route(params: {
    taskType: 'reasoning' | 'fast_scan' | 'coding' | 'embedding'
    dataClearance: SelfImpulseDataClass
    budgetRemainingUsd?: number
  }): ModelEndpoint {
    const clearanceOrder: Record<SelfImpulseDataClass, number> = {
      public: 0,
      internal: 1,
      confidential: 2,
      restricted: 3
    }
    const requiredClearance = clearanceOrder[params.dataClearance]

    const eligible = this.registry.filter(
      (m) => clearanceOrder[m.maxClearanceAllowed] >= requiredClearance
    )

    if (eligible.length === 0) {
      throw new Error(`No approved model endpoint has clearance for data class '${params.dataClearance}'`)
    }

    if (params.dataClearance === 'restricted') {
      const local = eligible.find((m) => m.provider === 'local_ollama')
      if (local) return local
    }

    if (params.taskType === 'fast_scan' || (params.budgetRemainingUsd !== undefined && params.budgetRemainingUsd < 0.05)) {
      eligible.sort((a, b) => a.costPer1kTokensUsd - b.costPer1kTokensUsd)
      return eligible[0]
    }

    const premier = eligible.find((m) => m.modelName.includes('sonnet') || m.modelName.includes('gpt-4o'))
    return premier || eligible[0]
  }
}
