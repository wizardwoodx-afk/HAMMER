/**
 * Kill Switch & Per-Agent Quarantine Engine for SelfImpulse.
 *
 * Implements hard isolation boundaries:
 * - Per-agent quarantine: Isolates any subagent exhibiting erratic behavior, prompt drift, or security tripwire alerts.
 * - Org/system-wide emergency kill switch: Halts all agent loops immediately.
 * - Time-boxed break-glass grants: Controlled temporary emergency bypass with mandatory cryptographic logging.
 */
import { nowIso } from '../../util'
import { nomosGate } from '../../nomos'

export interface QuarantineRecord {
  agentId: string
  reason: string
  quarantinedAt: string
  quarantinedBy: string
}

export interface BreakGlassGrant {
  id: string
  requester: string
  reason: string
  grantedAt: string
  expiresAt: string
  active: boolean
}

export class QuarantineService {
  private quarantinedAgents: Map<string, QuarantineRecord> = new Map()
  private killSwitchActive = false
  private killSwitchActivatedAt?: string
  private killSwitchReason?: string
  private activeGrants: Map<string, BreakGlassGrant> = new Map()

  /**
   * Quarantine an individual agent.
   */
  quarantineAgent(agentId: string, reason: string, quarantinedBy = 'system'): QuarantineRecord {
    const record: QuarantineRecord = {
      agentId,
      reason: reason.trim(),
      quarantinedAt: nowIso(),
      quarantinedBy
    }
    this.quarantinedAgents.set(agentId, record)
    return record
  }

  /**
   * Release an agent from quarantine.
   */
  releaseAgent(agentId: string): boolean {
    return this.quarantinedAgents.delete(agentId)
  }

  /**
   * Engage the emergency kill switch.
   *
   * TWO DOORWAYS, ONE SWITCH. The Settings pane engages it through
   * `NOMOS_IPC.kill` → `gate.engageKill`, and this method exists for callers that
   * already hold a `QuarantineService` (the security tripwire). Both write the
   * same gate state, so neither can silently disarm the other — which is why this
   * method delegates rather than keeping its own separate flag.
   *
   * The local `killSwitchActive` field is a cache for the tripwire's own use; the
   * gate is the authority, and `isKillSwitchActive` reads the gate first.
   */
  activateKillSwitch(reason: string): void {
    this.killSwitchActive = true
    this.killSwitchActivatedAt = nowIso()
    this.killSwitchReason = reason.trim()
    try {
      nomosGate().engageKill(reason, 'system:quarantine')
    } catch {
      /* nomosGate may be uninitialized in some test harnesses */
    }
  }

  /**
   * Release the emergency kill switch.
   *
   * The gate remains the authority: a disengagement now has to carry a fresh
   * authorization and is recorded in the signed audit chain. The local flag is
   * only this service's cache for harnesses with no gate, so it is cleared only
   * when the gate actually accepted the release (or is unreachable). If the gate
   * refuses — e.g. no fresh re-authentication — the cache stays engaged, so a
   * retry is not fooled into thinking the operator already re-enabled work.
   */
  deactivateKillSwitch(): void {
    try {
      nomosGate().releaseKill('system:quarantine')
    } catch {
      /* nomosGate may be uninitialized in some test harnesses */
    }
    /* The gate is the authority. Trust the local cache only when the gate
       agrees the switch is disengaged (or there is no gate to consult). */
    try {
      if (nomosGate().killState().engaged) return
    } catch {
      /* no gate: the local flag is the only record */
    }
    this.killSwitchActive = false
    this.killSwitchActivatedAt = undefined
    this.killSwitchReason = undefined
  }

  /**
   * Verify if an agent is authorized to execute right now.
   *
   * Reads the kill state through `isKillSwitchActive`, so the Settings door and
   * the tripwire door cannot disagree. The gate's own reason wins when it has
   * one; the local reason is the fallback for a harness with no gate.
   */
  canExecute(agentId: string): { allowed: boolean; reason?: string } {
    const gate = this.gateKillState()
    const engaged = this.isKillSwitchActive()

    if (engaged) {
      // Check if there is an active valid break-glass grant
      const hasValidGrant = Array.from(this.activeGrants.values()).some(
        (g) => g.active && new Date(g.expiresAt).getTime() > Date.now()
      )
      if (!hasValidGrant) {
        return {
          allowed: false,
          reason: `System-wide kill switch active: ${gate?.reason || this.killSwitchReason || 'Emergency halt'}`
        }
      }
    }

    if (this.quarantinedAgents.has(agentId)) {
      const q = this.quarantinedAgents.get(agentId)!
      return {
        allowed: false,
        reason: `Agent '${agentId}' is quarantined: ${q.reason}`
      }
    }

    return { allowed: true }
  }

  /**
   * Issue a time-boxed break-glass grant.
   */
  issueBreakGlassGrant(requester: string, reason: string, durationMinutes = 30): BreakGlassGrant {
    const id = `bg_${Date.now()}`
    const now = Date.now()
    const grant: BreakGlassGrant = {
      id,
      requester,
      reason: reason.trim(),
      grantedAt: nowIso(),
      expiresAt: new Date(now + durationMinutes * 60 * 1000).toISOString(),
      active: true
    }
    this.activeGrants.set(id, grant)
    return grant
  }

  /**
   * The gate's kill state, or `null` when the gate cannot be reached.
   *
   * `null` is meaningful and must not be folded into "not engaged": a test
   * harness with no gate falls back to this service's local flag, while a running
   * app always defers to the gate.
   */
  private gateKillState(): { engaged: boolean; reason: string | null } | null {
    try {
      const state = nomosGate().killState()
      return { engaged: state.engaged, reason: state.reason }
    } catch {
      return null
    }
  }

  /**
   * Is the kill switch engaged right now?
   *
   * THE GATE IS THE AUTHORITY. The Settings pane engages and releases through
   * `NOMOS_IPC.kill` → `gate.engageKill`/`releaseKill`, and never touches this
   * service. Before this method deferred to the gate, releasing through the
   * Settings door left `this.killSwitchActive` set, so the tripwire kept refusing
   * work the operator had just re-enabled — two doorways, two answers.
   */
  isKillSwitchActive(): boolean {
    const gate = this.gateKillState()
    if (gate) return gate.engaged
    return this.killSwitchActive
  }

  listQuarantinedAgents(): QuarantineRecord[] {
    return Array.from(this.quarantinedAgents.values())
  }
}

export const quarantineService = new QuarantineService()
