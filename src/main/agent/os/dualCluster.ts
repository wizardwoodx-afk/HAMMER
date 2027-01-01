import { join } from 'node:path'

export type ClusterId = 'personal' | 'work'

export interface ClusterProfile {
  id: ClusterId
  vaultFile: string
  memoryNamespace: string
  browserProfileDir: string
  cognitiveStyle: 'system1_coach' | 'system2_audit'
  quietHoursPolicy: 'evening_weekend_active' | 'workday_only'
}

export interface BusyFreeSlot {
  startIso: string
  endIso: string
  status: 'busy' | 'free'
}

export interface ModeMismatchResult {
  mismatch: boolean
  activeCluster: ClusterId
  suggestedCluster: ClusterId
  confidence: number
  reasons: string[]
  latencyMs: number
}

const WORK_MARKERS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(nda|confidential|proprietary|internal only|trade secret)\b/i, reason: 'Contains confidentiality / NDA marker' },
  { pattern: /\b(jira|confluence|okta|sso|saml|scim|siem|soc2|eu ai act)\b/i, reason: 'References enterprise IT / compliance tooling' },
  { pattern: /\b(invoice|purchase order|po#|erpnext|crm|payroll|quarterly board)\b/i, reason: 'References enterprise finance / ERP / CRM workflow' },
  { pattern: /\b(pull request|prod deploy|incident|sev[0-2]|pagerduty)\b/i, reason: 'References engineering / production operations' },
]

const PERSONAL_MARKERS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(grocery|workout|gym|doctor|dentist|family|vacation|birthday)\b/i, reason: 'References personal life / health / family errand' },
  { pattern: /\b(whatsapp|telegram|personal gmail|spotify|netflix)\b/i, reason: 'References personal messaging or media account' },
]

/**
 * Sub-50ms deterministic pre-send Mode-Mismatch interceptor.
 * Prevents accidental cross-contamination between Personal and Work clusters.
 */
export function interceptModeMismatch(text: string, activeCluster: ClusterId): ModeMismatchResult {
  const started = performance.now()
  const reasons: string[] = []
  const markers = activeCluster === 'personal' ? WORK_MARKERS : PERSONAL_MARKERS
  for (const { pattern, reason } of markers) {
    if (pattern.test(text)) reasons.push(reason)
  }
  const suggestedCluster: ClusterId =
    reasons.length > 0 ? (activeCluster === 'personal' ? 'work' : 'personal') : activeCluster
  return {
    mismatch: reasons.length > 0,
    activeCluster,
    suggestedCluster,
    confidence: reasons.length === 0 ? 0 : Math.min(0.99, 0.55 + reasons.length * 0.15),
    reasons,
    latencyMs: Number((performance.now() - started).toFixed(3)),
  }
}

/**
 * Zero-Knowledge Busy/Free Bridge: projects ONLY anonymous time blocks
 * across Personal and Work clusters without ever sharing titles or notes.
 */
export class BusyFreeBridge {
  private readonly schedules: Record<ClusterId, Array<{ startIso: string; endIso: string }>> = {
    personal: [],
    work: [],
  }

  recordBusyBlock(cluster: ClusterId, startIso: string, endIso: string): void {
    this.schedules[cluster].push({ startIso, endIso })
  }

  projectAnonymousAvailability(fromCluster: ClusterId): BusyFreeSlot[] {
    return this.schedules[fromCluster].map((slot) => ({
      startIso: slot.startIso,
      endIso: slot.endIso,
      status: 'busy',
    }))
  }

  clearCluster(cluster: ClusterId): void {
    this.schedules[cluster] = []
  }
}

/**
 * Atomic Dual-Cluster Controller managing isolated Personal & Work vaults,
 * memory namespaces, browser profiles, and cognitive defaults.
 */
export class DualClusterController {
  private activeCluster: ClusterId = 'personal'
  readonly bridge = new BusyFreeBridge()

  constructor(private readonly rootDir: string) {}

  getActiveCluster(): ClusterId {
    return this.activeCluster
  }

  getProfile(cluster: ClusterId = this.activeCluster): ClusterProfile {
    if (cluster === 'work') {
      return {
        id: 'work',
        vaultFile: join(this.rootDir, 'work.db'),
        memoryNamespace: 'work:provenance-graph',
        browserProfileDir: join(this.rootDir, 'browser-work'),
        cognitiveStyle: 'system2_audit',
        quietHoursPolicy: 'workday_only',
      }
    }
    return {
      id: 'personal',
      vaultFile: join(this.rootDir, 'personal.db'),
      memoryNamespace: 'personal:associative-habit',
      browserProfileDir: join(this.rootDir, 'browser-personal'),
      cognitiveStyle: 'system1_coach',
      quietHoursPolicy: 'evening_weekend_active',
    }
  }

  switchCluster(target: ClusterId): ClusterProfile {
    this.activeCluster = target
    return this.getProfile(target)
  }
}
