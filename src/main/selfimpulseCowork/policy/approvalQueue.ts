/**
 * SelfImpulse Enterprise Approval Queue: Risk-Tiered Human-in-the-Loop Escalation.
 */

import { ActionRequest, SelfImpulseRiskTier } from '../../../shared/selfimpulseCowork/contracts'

export interface PendingApproval {
  id: string
  actionRequest: ActionRequest
  tier: SelfImpulseRiskTier
  requiredApprovers: string[]
  approvalsCollected: Array<{
    approverRole: string
    timestamp: number
    mfaVerified?: boolean
    /** Verified approver identity asserted by the trusted main process. */
    verifiedApproverId?: string
  }>
  createdAt: number
  expiresAt: number
  diffPreview?: string
  status: 'pending' | 'approved' | 'denied' | 'expired'
  rejectionReason?: string
}

export class SelfImpulseApprovalQueue {
  private queue: Map<string, PendingApproval> = new Map()

  public enqueue(
    request: ActionRequest,
    options: {
      tier: SelfImpulseRiskTier
      requiredApprovers: string[]
      ttlMs: number
      diffPreview?: string
    }
  ): PendingApproval {
    // Dual control requires distinct approvers: a duplicate role would let a
    // single approval satisfy two required slots, collapsing the policy.
    if (new Set(options.requiredApprovers).size !== options.requiredApprovers.length) {
      throw new Error(
        'Approval policy error: required approvers must be distinct roles (duplicate roles collapse dual control).'
      )
    }

    const now = Date.now()
    const approval: PendingApproval = {
      id: request.id,
      actionRequest: request,
      tier: options.tier,
      requiredApprovers: options.requiredApprovers,
      approvalsCollected: [],
      createdAt: now,
      expiresAt: now + options.ttlMs,
      diffPreview: options.diffPreview,
      status: 'pending'
    }

    this.queue.set(approval.id, approval)
    return approval
  }

  public resolve(
    actionRequestId: string,
    decision: {
      approved: boolean
      approverRole: string
      reason?: string
      stepUpMfaToken?: string
      /** Verified approver identity asserted by the trusted main process, never the renderer. */
      verifiedApproverId?: string
    }
  ): { status: PendingApproval['status']; completed: boolean; reason?: string } {
    const item = this.queue.get(actionRequestId)
    if (!item) return { status: 'denied', completed: false, reason: 'Approval request not found' }

    if (Date.now() > item.expiresAt) {
      item.status = 'expired'
      return { status: 'expired', completed: true, reason: 'Approval request timed out' }
    }

    if (!decision.approved) {
      item.status = 'denied'
      item.rejectionReason = decision.reason || 'Denied by approver'
      return { status: 'denied', completed: true, reason: item.rejectionReason }
    }

    // Fail closed: the renderer can only send self-asserted `approverRole` and
    // `stepUpMfaToken` strings. Without an identity asserted by the trusted main
    // process there is no way to attribute this approval to a real approver, so
    // it is denied rather than honoured.
    if (!decision.verifiedApproverId) {
      return {
        status: 'denied',
        completed: true,
        reason:
          'Approval denied: no verified approver identity is available; renderer-supplied approverRole and step-up MFA tokens are not trusted as identity.'
      }
    }

    if (item.tier === 'T4_financial_legal' && !decision.stepUpMfaToken) {
      return {
        status: 'pending',
        completed: false,
        reason: 'Risk tier T4 requires verified step-up MFA token'
      }
    }

    // Distinct-approver enforcement: one identity cannot satisfy two roles.
    if (
      item.approvalsCollected.some(
        (c) => c.verifiedApproverId === decision.verifiedApproverId
      )
    ) {
      return { status: 'pending', completed: false, reason: 'Awaiting a distinct secondary approver' }
    }

    item.approvalsCollected.push({
      approverRole: decision.approverRole,
      timestamp: Date.now(),
      mfaVerified: Boolean(decision.stepUpMfaToken),
      verifiedApproverId: decision.verifiedApproverId
    })

    const hasRequiredRoles = item.requiredApprovers.every((role) =>
      item.approvalsCollected.some((c) => c.approverRole === role)
    )

    if (hasRequiredRoles || item.approvalsCollected.length >= item.requiredApprovers.length) {
      item.status = 'approved'
      return { status: 'approved', completed: true }
    }

    return { status: 'pending', completed: false, reason: 'Awaiting secondary approval' }
  }

  public getPending(): PendingApproval[] {
    const now = Date.now()
    return Array.from(this.queue.values()).filter(
      (a) => a.status === 'pending' && a.expiresAt > now
    )
  }

  public getApproval(id: string): PendingApproval | undefined {
    return this.queue.get(id)
  }
}
