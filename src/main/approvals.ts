import { realpathSync } from 'node:fs'
import { sendApprovalRequest } from './emitter'
import { isWithin } from './security'
import { store } from './store'
import { newId, nowIso } from './util'
import { riskTierFor, tierContractFor, type TierInput } from './nomos/riskTiers'
import type {
  ApprovalDecision,
  ApprovalIdentity,
  ApprovalRequest,
  ApprovalReview
} from '@shared/types'

/**
 * How long an unanswered question stays answerable.
 *
 * Exported because `QuarantineGate` races a timer against the same question: a
 * gate that expires in three seconds while the dialog is still on screen is not
 * a human approval path, it is a timeout with a UI attached.
 */
export const DEFAULT_TTL_MS = 5 * 60 * 1000

interface Grant {
  tool: string
  /** Set when "always" was scoped to one folder; absent means the whole task. */
  folder?: string
}

interface Pending {
  request: ApprovalRequest
  resolve: (outcome: ApprovalOutcome) => void
  /** Every responder waits for the request's terminal state, not merely its own vote. */
  settled: Promise<void>
  resolveSettled: () => void
  timer: NodeJS.Timeout
}

export type ApprovalIdentityProvider = (request: ApprovalRequest) => ApprovalIdentity | null

/** What a human comes back with: a yes/no for a permission, and the words they
 *  chose for a question. A lapsed request resolves to neither. */
export interface ApprovalOutcome {
  approved: boolean
  answer?: string
}

type PendingChangedListener = () => void

/** A folder that cannot be resolved is not a folder that may be granted. */
function realFolder(folder: string): string | null {
  try {
    return realpathSync(folder)
  } catch {
    return null
  }
}

class ApprovalBroker {
  private pending = new Map<string, Pending>()
  private always = new Map<string, Grant[]>()
  private identityProvider?: ApprovalIdentityProvider
  /* Every path that adds or removes a pending request announces itself here, so
   * the main process can raise and drop its out-of-window signal from one place
   * instead of having to remember each of them. */
  private pendingChangedListeners = new Set<PendingChangedListener>()

  /** Installed by trusted main-process authentication, never by the renderer. */
  setApprovalIdentityProvider(provider?: ApprovalIdentityProvider): void {
    this.identityProvider = provider
  }

  onPendingChanged(listener: PendingChangedListener): () => void {
    this.pendingChangedListeners.add(listener)
    return () => {
      this.pendingChangedListeners.delete(listener)
    }
  }

  private notifyPendingChanged(): void {
    for (const listener of this.pendingChangedListeners) {
      try {
        listener()
      } catch {
        /* The signal lives outside the approval flow; a failure in it must never
         * decide the outcome of the request itself. */
      }
    }
  }

  request(
    taskId: string,
    input: {
      tool: string
      title: string
      summary: string
      details?: string
      risk: 'low' | 'medium' | 'high'
      allowAlways?: boolean
      grantFolder?: string
      ttlMs?: number
      review?: ApprovalReview
      /** What the action actually is, when the caller can say: the tier table
       *  reads the effect, not just the risk label. */
      effect?: Omit<TierInput, 'tool' | 'risk'>
    }
  ): Promise<boolean> {
    const ttl = input.ttlMs && input.ttlMs > 0 ? input.ttlMs : DEFAULT_TTL_MS
    let escalation: ApprovalRequest['escalation'] = undefined
    /* T4 of the risk table is not configurable. A settings flag can add
     * scrutiny to a risky action; nothing can take the second person away from
     * one that spends money or signs something, because that is the one class
     * where being wrong is paid for after the fact. */
    const declaredTier = input.effect
      ? riskTierFor({ tool: input.tool, risk: input.risk, ...input.effect })
      : null
    try {
      const gov = store.getPublicSettings().governance
      if (declaredTier === 'T4') {
        escalation = {
          requiredRole: gov?.approvalEscalation?.escalationRole ?? 'admin',
          dualApproval: true,
          requiredApprovers: 2,
          state: 'pending',
          decisions: [],
          reason: tierContractFor({ tool: input.tool, risk: input.risk, ...input.effect }).description
        }
      } else if (gov?.approvalEscalation?.enabled && input.risk === 'high') {
        escalation = {
          requiredRole: gov.approvalEscalation.escalationRole,
          dualApproval: gov.approvalEscalation.requireDualApprovalForHighRisk,
          requiredApprovers: gov.approvalEscalation.requireDualApprovalForHighRisk ? 2 : 1,
          state: 'pending',
          decisions: [],
          reason: "This task's governance settings flag high-risk actions for extra review."
        }
      }
    } catch {
      // A settings store that cannot be read cannot relax the tier table.
      if (declaredTier === 'T4') {
        escalation = {
          requiredRole: 'admin',
          dualApproval: true,
          requiredApprovers: 2,
          state: 'pending',
          decisions: [],
          reason: 'spending money or signing something takes two people, separately'
        }
      }
    }

    const request: ApprovalRequest = {
      id: newId('approval'),
      taskId,
      tool: input.tool,
      title: input.title,
      summary: input.summary,
      details: input.details,
      risk: input.risk,
      /* T2 of the tier table is "agree to the destination once", so the card
       * offers the repeatable agreement for an outside reach. T3 is every call,
       * so nothing here widens a standing grant past what the tier says.
       *
       * The clamp lives HERE, in the broker, not in callers: the runtime passes
       * `allowAlways: tool.allowAlways !== false` (true for most tools), which
       * used to defeat the tier table entirely — one "always" click permanently
       * disabled approval, including T4 dual-approval, for destructive and
       * financial tools. A caller may only *offer* a standing grant when the
       * declared tier actually permits one (T2: once-per-scope). Callers that
       * declare no effect (declaredTier null) keep the legacy behaviour:
       * their explicit `allowAlways` is honoured, and the default is none. */
      allowAlways:
        declaredTier !== null
          ? declaredTier === 'T2'
          : (input.allowAlways ?? false),
      grantFolder: input.grantFolder,
      expiresAt: new Date(Date.now() + ttl).toISOString(),
      review: input.review,
      escalation,
      createdAt: nowIso()
    }
    if (declaredTier === 'T3' && !input.review) {
      /* T3 promises a person they will see what changes. Saying so in the log
       * is the honest half of that; inventing a preview would be the dishonest
       * half. */
      console.warn(`[approvals] "${input.tool}" is a tier T3 action and supplied nothing to show before it runs`)
    }

    sendApprovalRequest(request)

    return new Promise<boolean>((resolve) => {
      let resolveSettled!: () => void
      const settled = new Promise<void>((done) => { resolveSettled = done })
      const timer = setTimeout(() => {
        this.expire(request.id)
      }, ttl)
      this.pending.set(request.id, {
        request,
        resolve: (outcome) => resolve(outcome.approved),
        settled,
        resolveSettled,
        timer
      })
      this.notifyPendingChanged()
    })
  }

  /**
   * Put a question to the person using the app and wait for their words.
   *
   * This exists because `rook_ask_clarification` used to mint a gate object,
   * return `awaiting_human_response`, and carry straight on: the run was never
   * halted and nobody was ever asked, so an agent could report that a human had
   * approved a fork while no human had seen it. A question now travels the same
   * channel as a permission, and a lapse reads as a lapse.
   */
  ask(
    taskId: string,
    input: {
      question: string
      context: string
      /** Longer material under the question (a plan, a diff); defaults to the
       *  context so an existing caller's card reads exactly as before. */
      details?: string
      options?: string[]
      ttlMs?: number
      /** The tool asking, so the card says what the question belongs to.
       *  Defaults to `clarify`, the original asker. */
      tool?: string
    }
  ): Promise<ApprovalOutcome> {
    const ttl = input.ttlMs && input.ttlMs > 0 ? input.ttlMs : DEFAULT_TTL_MS
    const request: ApprovalRequest = {
      id: newId('question'),
      taskId,
      tool: input.tool ?? 'clarify',
      title: input.question,
      summary: input.context,
      details: input.details ?? input.context,
      risk: 'low',
      allowAlways: false,
      options: input.options,
      expiresAt: new Date(Date.now() + ttl).toISOString(),
      createdAt: nowIso()
    }

    sendApprovalRequest(request)

    return new Promise<ApprovalOutcome>((resolve) => {
      let resolveSettled!: () => void
      const settled = new Promise<void>((done) => { resolveSettled = done })
      const timer = setTimeout(() => {
        this.expire(request.id)
      }, ttl)
      this.pending.set(request.id, { request, resolve, settled, resolveSettled, timer })
      this.notifyPendingChanged()
    })
  }

  private isExpired(item: Pending): boolean {
    const at = item.request.expiresAt ? Date.parse(item.request.expiresAt) : NaN
    return Number.isFinite(at) && at <= Date.now()
  }

  private finish(id: string, item: Pending, approved: boolean, answer?: string, notify = true): void {
    clearTimeout(item.timer)
    this.pending.delete(id)
    if (item.request.escalation) item.request.escalation.state = approved ? 'approved' : 'denied'
    if (notify) this.notifyPendingChanged()
    item.resolve({ approved, answer })
    item.resolveSettled()
  }

  private expire(id: string): void {
    const item = this.pending.get(id)
    if (!item) return
    this.finish(id, item, false)
  }

  /** The object form is the IPC contract. The positional overload remains for
   * trusted main-process callers that predate it. */
  respond(id: string, decision: ApprovalDecision, identity?: ApprovalIdentity): Promise<void>
  respond(id: string, approved: boolean, always?: boolean, answer?: string): Promise<void>
  respond(
    id: string,
    decisionOrApproved: ApprovalDecision | boolean,
    identityOrAlways?: ApprovalIdentity | boolean,
    answer?: string
  ): Promise<void> {
    const item = this.pending.get(id)
    if (!item) return Promise.resolve()
    if (this.isExpired(item)) {
      this.expire(id)
      return item.settled
    }

    const decision: ApprovalDecision = typeof decisionOrApproved === 'boolean'
      ? { id, approved: decisionOrApproved, always: identityOrAlways === true, answer }
      : decisionOrApproved
    const explicitIdentity = typeof identityOrAlways === 'object' ? identityOrAlways : undefined
    const escalation = item.request.escalation

    if (escalation) {
      let identity: ApprovalIdentity | null = null
      try {
        identity = explicitIdentity ?? this.identityProvider?.(item.request) ?? null
      } catch {
        // Authentication failures cannot relax an escalation.
      }
      /* Local single-user app: no identity provider is ever installed in
       * production (only tests install one), so without this fallback every
       * escalated approval instantly denied even when the owner clicked
       * Allow — a dead end the card pretended was a sign-in problem. When
       * ONE approver suffices, the person at this keyboard IS that approver;
       * dual approval still requires two distinct identities and stays
       * impossible locally by design. */
      if (!identity && !this.identityProvider && escalation.requiredApprovers === 1) {
        /* `requiredRole` is stored as a plain string; the identity contract
         * wants the role union. Only the three known roles can be satisfied
         * locally — anything else falls through to the fail-closed deny. */
        const knownRoles: ApprovalIdentity['role'][] = ['admin', 'security_officer', 'lead_engineer']
        const localRole = knownRoles.find((role) => role === escalation.requiredRole)
        if (localRole) identity = { id: 'local-owner', role: localRole }
      }
      const approverId = typeof identity?.id === 'string' ? identity.id.trim() : ''
      if (!approverId || !identity || identity.role !== escalation.requiredRole) {
        this.finish(id, item, false)
        return item.settled
      }
      const distinctId = approverId.toLocaleLowerCase()
      if (escalation.decisions.some((entry) => entry.id.toLocaleLowerCase() === distinctId)) {
        return Promise.reject(new Error('Dual approval requires distinct approvers.'))
      }
      escalation.decisions.push({
        id: approverId,
        role: identity.role,
        approved: decision.approved,
        decidedAt: nowIso()
      })
      if (!decision.approved) {
        this.finish(id, item, false, decision.answer)
        return item.settled
      }
      const approvals = escalation.decisions.filter((entry) => entry.approved).length
      if (approvals < escalation.requiredApprovers) {
        // Republish the same id with its accumulated state. Existing renderer
        // queues replace by id, and each respond promise remains pending until quorum.
        sendApprovalRequest(item.request)
        return item.settled
      }
    }

    if (decision.approved && decision.always && item.request.allowAlways) {
      const folder = item.request.grantFolder
      const resolved = folder ? realFolder(folder) : undefined
      if (!folder || resolved) {
        const grant: Grant = resolved
          ? { tool: item.request.tool, folder: resolved }
          : { tool: item.request.tool }
        const list = this.always.get(item.request.taskId) ?? []
        const recorded = list.some(
          (existing) => existing.tool === grant.tool && existing.folder === grant.folder
        )
        if (!recorded) list.push(grant)
        this.always.set(item.request.taskId, list)
      }
    }
    this.finish(id, item, decision.approved, decision.answer)
    return item.settled
  }

  /**
   * A folder-scoped grant answers only for that tool targeting a path inside
   * that real folder; without a target it answers nothing, so a caller that
   * cannot say where the action lands gets no standing permission.
   */
  isAlwaysAllowed(taskId: string, tool: string, targetPath?: string): boolean {
    const grants = this.always.get(taskId)
    if (!grants) return false
    return grants.some((grant) => {
      if (grant.tool !== tool) return false
      if (!grant.folder) return true
      return targetPath !== undefined && isWithin(grant.folder, targetPath)
    })
  }

  listPending(): ApprovalRequest[] {
    for (const [id, item] of [...this.pending]) {
      if (this.isExpired(item)) this.expire(id)
    }
    return Array.from(this.pending.values()).map((item) => item.request)
  }

  cancelTask(taskId: string): void {
    let changed = false
    for (const [id, item] of this.pending) {
      if (item.request.taskId === taskId) {
        this.finish(id, item, false, undefined, false)
        changed = true
      }
    }
    if (changed) this.notifyPendingChanged()
  }

  cancelAll(): void {
    if (this.pending.size === 0) return
    for (const [id, item] of this.pending) this.finish(id, item, false)
  }
}

export const approvals = new ApprovalBroker()
