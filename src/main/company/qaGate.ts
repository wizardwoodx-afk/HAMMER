/**
 * Mandatory QA review gate and org-role router for SelfImpulse company tasks.
 */

export type OrgRole = 'CEO' | 'CTO' | 'StaffEngineer' | 'QA' | 'Researcher'

export type QaReviewStatus = 'pending_review' | 'approved' | 'rejected'

export interface QaReviewItem {
  taskId: string
  authorAgentId: string
  reviewerRole: OrgRole
  summary: string
  status: QaReviewStatus
  feedback?: string
  updatedAt: string
}

export class QaReviewGate {
  private readonly items = new Map<string, QaReviewItem>()

  submitForReview(taskId: string, authorAgentId: string, summary: string, reviewerRole: OrgRole = 'QA'): QaReviewItem {
    const item: QaReviewItem = {
      taskId,
      authorAgentId,
      reviewerRole,
      summary,
      status: 'pending_review',
      updatedAt: new Date().toISOString()
    }
    this.items.set(taskId, item)
    return item
  }

  approve(taskId: string, feedback?: string): QaReviewItem | null {
    const item = this.items.get(taskId)
    if (!item) return null
    item.status = 'approved'
    item.feedback = feedback
    item.updatedAt = new Date().toISOString()
    return item
  }

  reject(taskId: string, feedback: string): QaReviewItem | null {
    const item = this.items.get(taskId)
    if (!item) return null
    item.status = 'rejected'
    item.feedback = feedback
    item.updatedAt = new Date().toISOString()
    return item
  }

  canCloseTask(taskId: string): boolean {
    return this.items.get(taskId)?.status === 'approved'
  }

  listPending(): QaReviewItem[] {
    return Array.from(this.items.values()).filter((i) => i.status === 'pending_review')
  }
}

export const qaReviewGate = new QaReviewGate()
