/**
 * SelfImpulse Enterprise Budget Meter: Enforces token, tool call, USD, and wall-clock limits.
 */

import { BudgetQuota } from '../../../shared/selfimpulseCowork/contracts'

export interface BudgetConsumption {
  tokensUsed: number
  usdSpent: number
  toolCallsMade: number
  wallMsElapsed: number
  startedAt: number
}

export class SelfImpulseBudgetMeter {
  private quota: BudgetQuota
  private consumption: BudgetConsumption

  constructor(quota: BudgetQuota) {
    this.quota = quota
    this.consumption = {
      tokensUsed: 0,
      usdSpent: 0,
      toolCallsMade: 0,
      wallMsElapsed: 0,
      startedAt: Date.now()
    }
  }

  public recordUsage(usage: {
    tokens?: number
    usd?: number
    toolCalls?: number
  }): {
    exceeded: boolean
    warning: boolean
    reason?: string
    usageFraction: number
  } {
    this.consumption.tokensUsed += usage.tokens || 0
    this.consumption.usdSpent += usage.usd || 0
    this.consumption.toolCallsMade += usage.toolCalls || 0
    this.consumption.wallMsElapsed = Date.now() - this.consumption.startedAt

    const tokenRatio = this.consumption.tokensUsed / this.quota.maxTokens
    const usdRatio = this.consumption.usdSpent / this.quota.maxUsd
    const toolRatio = this.consumption.toolCallsMade / this.quota.maxToolCalls
    const timeRatio = this.consumption.wallMsElapsed / this.quota.maxWallMs

    const maxRatio = Math.max(tokenRatio, usdRatio, toolRatio, timeRatio)

    if (maxRatio >= 1.0) {
      let metric = 'spend'
      if (tokenRatio >= 1.0) metric = 'tokens'
      else if (usdRatio >= 1.0) metric = 'USD budget'
      else if (toolRatio >= 1.0) metric = 'tool call limit'
      else if (timeRatio >= 1.0) metric = 'wall clock timeout'

      return {
        exceeded: true,
        warning: true,
        reason: `Budget quota exceeded on ${metric} (${(maxRatio * 100).toFixed(0)}%)`,
        usageFraction: maxRatio
      }
    }

    const warning = maxRatio >= 0.8
    return {
      exceeded: false,
      warning,
      reason: warning ? `Budget warning: ${(maxRatio * 100).toFixed(0)}% consumed` : undefined,
      usageFraction: maxRatio
    }
  }

  public getConsumption(): Readonly<BudgetConsumption> {
    return {
      ...this.consumption,
      wallMsElapsed: Date.now() - this.consumption.startedAt
    }
  }

  public getQuota(): Readonly<BudgetQuota> {
    return { ...this.quota }
  }
}
