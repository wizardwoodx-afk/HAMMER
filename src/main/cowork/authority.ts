import type { CoworkAdmission, CoworkMandate, CoworkSecurityContext } from '@shared/cowork'

/**
 * The authority boundary.
 *
 * Identity, policy and approval are checked here, outside the model and
 * outside the prompt. A context-only input — a document, a webhook body, a
 * message from a bot — never carries authority, and a mandate that has been
 * revoked or has expired grants nothing, whatever the case says.
 */

export type CoworkOperation =
  | 'read'
  | 'search'
  | 'write'
  | 'execute'
  | 'send'
  | 'export'
  | 'approve'
  | 'configure'

const READ_ONLY: CoworkOperation[] = ['read', 'search']

export class AuthorityError extends Error {
  readonly code: 'not-permitted' | 'expired' | 'revoked' | 'separation-of-duties' | 'no-mandate'

  constructor(code: AuthorityError['code'], message: string) {
    super(message)
    this.name = 'AuthorityError'
    this.code = code
  }
}

/** Read-only work needs no mandate; anything else does. */
export function requiresMandate(operation: CoworkOperation): boolean {
  return !READ_ONLY.includes(operation)
}

/**
 * Admission. A request is something a person asked for. An opportunity is
 * something the system inferred. Context is something it merely read. Only the
 * first two can start work, and only the first can carry the requester's
 * authority forward.
 */
export function admit(input: {
  kind: CoworkAdmission['kind']
  authenticated: boolean
  origin: string
  dedupKey: string
}): CoworkAdmission {
  const grantsAuthority = input.kind === 'request' && input.authenticated
  return {
    kind: input.kind,
    authenticated: input.authenticated,
    origin: input.origin,
    grantsAuthority,
    dedupKey: input.dedupKey
  }
}

export function admissionAllowsWork(admission: CoworkAdmission): boolean {
  if (admission.kind === 'context-only') return false
  if (admission.kind === 'opportunity') return admission.authenticated
  return true
}

export function mandateState(
  mandate: CoworkMandate | undefined,
  now: string
): 'active' | 'expired' | 'revoked' | 'none' {
  if (!mandate) return 'none'
  if (mandate.revokedAt) return 'revoked'
  if (mandate.expiresAt <= now) return 'expired'
  return 'active'
}

export interface AuthorizationRequest {
  context: CoworkSecurityContext
  mandate?: CoworkMandate
  operation: CoworkOperation
  /** The principal asking. A mandate is bound to the owner that was granted it. */
  principalId: string
  /** When the action needs a second pair of eyes, and who may give it. */
  separationOfDuties?: { required: boolean; reviewerId: string; actorId: string }
  now: string
}

/**
 * The check every sensitive action passes before it is dispatched. Delegated
 * authority is the intersection of the principal's grant, the mandate's scope,
 * and the operation's own rules — never the sum of them.
 */
export function authorize(request: AuthorizationRequest): { permitted: true } | { permitted: false; reason: string } {
  const { context, mandate, operation, principalId, now } = request

  if (context.mode !== 'co-work') {
    return { permitted: false, reason: 'This context belongs to another mode.' }
  }
  if (!context.policyVersion) {
    return { permitted: false, reason: 'No policy version is bound to this context.' }
  }
  if (mandate && mandate.policyVersion !== context.policyVersion) {
    return { permitted: false, reason: 'The mandate was issued under a different policy version.' }
  }
  if (requiresMandate(operation)) {
    const state = mandateState(mandate, now)
    if (state === 'none') {
      return { permitted: false, reason: 'This action needs a mandate, and the case has none.' }
    }
    if (state === 'expired') {
      return { permitted: false, reason: 'The mandate has expired.' }
    }
    if (state === 'revoked') {
      return { permitted: false, reason: 'The mandate was revoked.' }
    }
    if (mandate && !mandate.allowedOperations.includes(operation)) {
      return { permitted: false, reason: `The mandate does not allow "${operation}".` }
    }
    if (mandate && mandate.ownerId !== principalId && operation !== 'read') {
      return { permitted: false, reason: 'The mandate belongs to another owner.' }
    }
  }
  const duty = request.separationOfDuties
  if (duty?.required && duty.reviewerId === duty.actorId) {
    return { permitted: false, reason: 'A reviewer cannot approve their own restricted action.' }
  }
  return { permitted: true }
}

/** A mandate is bounded by its own limits; this is where the bound is read. */
export function withinLimits(
  mandate: CoworkMandate,
  used: { runs: number; tokens?: number; costUnits?: number }
): { allowed: boolean; reason?: string } {
  if (used.runs >= mandate.limits.maxRuns) {
    return { allowed: false, reason: 'The mandate has no runs left.' }
  }
  if (mandate.limits.maxTokens !== undefined && used.tokens !== undefined && used.tokens >= mandate.limits.maxTokens) {
    return { allowed: false, reason: 'The mandate has no tokens left.' }
  }
  if (
    mandate.limits.maxCostUnits !== undefined &&
    used.costUnits !== undefined &&
    used.costUnits >= mandate.limits.maxCostUnits
  ) {
    return { allowed: false, reason: 'The mandate has no budget left.' }
  }
  return { allowed: true }
}
