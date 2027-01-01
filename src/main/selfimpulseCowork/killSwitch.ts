/**
 * SelfImpulse Enterprise Emergency Kill Switch: Instant Containment.
 */

export interface KillSwitchTarget {
  scope: 'global' | 'agent_profile' | 'tool' | 'run'
  targetId?: string
  reason: string
  engagedAt: number
  engagedBy: string
}

export class SelfImpulseKillSwitch {
  private activeLocks: Map<string, KillSwitchTarget> = new Map()

  public engage(target: {
    scope: 'global' | 'agent_profile' | 'tool' | 'run'
    targetId?: string
    reason: string
    engagedBy?: string
  }): KillSwitchTarget {
    const key = this.getKey(target.scope, target.targetId)
    const lock: KillSwitchTarget = {
      scope: target.scope,
      targetId: target.targetId,
      reason: target.reason,
      engagedAt: Date.now(),
      engagedBy: target.engagedBy || 'operator'
    }
    this.activeLocks.set(key, lock)
    return lock
  }

  public release(scope: 'global' | 'agent_profile' | 'tool' | 'run', targetId?: string): boolean {
    const key = this.getKey(scope, targetId)
    return this.activeLocks.delete(key)
  }

  public isBlocked(check: {
    runId?: string
    agentRole?: string
    tool?: string
  }): { blocked: boolean; lock?: KillSwitchTarget } {
    const globalLock = this.activeLocks.get('global:*')
    if (globalLock) return { blocked: true, lock: globalLock }

    if (check.runId) {
      const runLock = this.activeLocks.get(`run:${check.runId}`)
      if (runLock) return { blocked: true, lock: runLock }
    }

    if (check.agentRole) {
      const roleLock = this.activeLocks.get(`agent_profile:${check.agentRole}`)
      if (roleLock) return { blocked: true, lock: roleLock }
    }

    if (check.tool) {
      const toolLock = this.activeLocks.get(`tool:${check.tool}`)
      if (toolLock) return { blocked: true, lock: toolLock }
    }

    return { blocked: false }
  }

  public getActiveLocks(): KillSwitchTarget[] {
    return Array.from(this.activeLocks.values())
  }

  private getKey(scope: string, targetId?: string): string {
    return `${scope}:${targetId || '*'}`
  }
}
