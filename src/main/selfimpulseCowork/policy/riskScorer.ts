/**
 * SelfImpulse Enterprise Risk Scorer: Multi-tier dynamic risk classification (T0 - T4).
 */

import { ActionRequest, SelfImpulseRiskTier } from '../../../shared/selfimpulseCowork/contracts'

export class SelfImpulseRiskScorer {
  public score(request: ActionRequest): {
    tier: SelfImpulseRiskTier
    factors: string[]
  } {
    const tool = request.tool.toLowerCase()
    const factors: string[] = []

    // Tier 4: Financial & Legal
    if (
      tool.includes('payment') ||
      tool.includes('transfer') ||
      tool.includes('contract.sign') ||
      tool.includes('invoice.approve') ||
      tool.includes('stripe')
    ) {
      factors.push('Financial transactions or binding legal contracts require dual-approval step-up')
      return { tier: 'T4_financial_legal', factors }
    }

    // Tier 3: Destructive / Production Changes
    if (
      tool.includes('delete') ||
      tool.includes('drop') ||
      tool.includes('deploy') ||
      tool.includes('prod') ||
      tool.includes('purge') ||
      tool.includes('rmdir') ||
      (tool.includes('shell') && this.isDestructiveShell(request.args))
    ) {
      factors.push('Destructive filesystem, database, or infrastructure modification')
      return { tier: 'T3_destructive', factors }
    }

    // Tier 2: External Communications & 3rd Party APIs
    if (
      tool.includes('email.send') ||
      tool.includes('slack.post') ||
      tool.includes('teams.post') ||
      tool.includes('http') ||
      tool.includes('webhook') ||
      tool.includes('mcp:github.create_pr') ||
      tool.includes('api.call')
    ) {
      factors.push('External side-effects or third-party communications')
      return { tier: 'T2_external', factors }
    }

    // Tier 1: Reversible local state changes
    if (
      tool.includes('write') ||
      tool.includes('edit') ||
      tool.includes('draft') ||
      tool.includes('create') ||
      tool.includes('save')
    ) {
      factors.push('Reversible local modification with snapshot undo capability')
      return { tier: 'T1_reversible', factors }
    }

    // Tier 0: Read-only observation
    factors.push('Read-only query, inspection, or search')
    return { tier: 'T0_read', factors }
  }

  private isDestructiveShell(args: unknown): boolean {
    if (!args || typeof args !== 'object') return false
    const cmd = (args as { command?: string; cmd?: string }).command || (args as { cmd?: string }).cmd || ''
    const lower = cmd.toLowerCase()
    return (
      lower.includes('rm -rf') ||
      lower.includes('del /f') ||
      lower.includes('format') ||
      lower.includes('drop database') ||
      lower.includes('shutdown')
    )
  }
}
