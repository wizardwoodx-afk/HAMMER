/**
 * Tower-style multi-agent gated merge coordinator for SelfImpulse.
 *
 * Validates parallel subagent contributions against required quality gates
 * (typecheck, tests, lint) before promoting changes.
 *
 * The same evaluator guards Rook change requests before they are applied. Its
 * gates are derived from the change-request record the kernel actually returns
 * (`src/main/rook/types.ts`), and anything that record does not establish is an
 * explicit `unknown` gate that blocks. A missing field is never read as a pass.
 */

/** A gate verdict. `'unknown'` means the data needed to decide was absent. */
export type GateVerdict = boolean | 'unknown'

export interface GateCheckResult {
  gate: string
  /** `true` passes; `false` fails; `'unknown'` blocks because nothing proved it. */
  passed: GateVerdict
  detail?: string
  /** Gates are required by default; `required: false` is reported but cannot block. */
  required?: boolean
}

export interface GatedMergeCandidate {
  agentId: string
  branchOrSlice: string
  filesChanged: readonly string[]
  gates: readonly GateCheckResult[]
}

export interface GatedMergeDecision {
  approved: boolean
  agentId: string
  /** Gates that explicitly failed (plus `changedFiles` when nothing would be merged). */
  failedGates: string[]
  /** Gates that could not be decided from the data provided; they block too. */
  unknownGates: string[]
  reason: string
}

function describeGate(gate: GateCheckResult): string {
  const verdict = gate.passed === true ? 'passed' : gate.passed === false ? 'failed' : 'unknown'
  return gate.detail ? `${gate.gate} (${verdict}: ${gate.detail})` : `${gate.gate} (${verdict})`
}

/**
 * Decides a gated merge. Only an explicit `true` satisfies a required gate:
 * `false` (failed) and `'unknown'` (no evidence) both refuse the merge.
 */
export function evaluateGatedMerge(candidate: GatedMergeCandidate): GatedMergeDecision {
  const blocking = candidate.gates.filter((g) => g.required !== false && g.passed !== true)
  const failedGates = blocking.filter((g) => g.passed === false).map((g) => g.gate)
  const unknownGates = blocking.filter((g) => g.passed === 'unknown').map((g) => g.gate)
  const noFiles = candidate.filesChanged.length === 0

  if (blocking.length > 0 || noFiles) {
    const reasons = blocking.map(describeGate)
    if (noFiles) reasons.push('changedFiles (failed: nothing to merge)')
    return {
      approved: false,
      agentId: candidate.agentId,
      failedGates: noFiles ? [...failedGates, 'changedFiles'] : failedGates,
      unknownGates,
      reason: `Blocked merge for ${candidate.agentId}: ${reasons.join('; ')}`
    }
  }

  return {
    approved: true,
    agentId: candidate.agentId,
    failedGates: [],
    unknownGates: [],
    reason: `Approved merge for ${candidate.agentId} (${candidate.filesChanged.length} files)`
  }
}

/**
 * The change-request data the gate can read. Every field is optional and typed
 * `unknown` because the record crosses an IPC boundary: a field the kernel does
 * not return must not be assumed, and a malformed one must not be trusted.
 *
 * A Rook `ChangeRequest` (`src/main/rook/types.ts`) is assignable as-is. The
 * reviewer and check fields are accepted because a richer record may carry
 * them, but nothing here invents data the kernel does not return.
 */
export interface ChangeRequestGateInput {
  id?: unknown
  status?: unknown
  targetBranch?: unknown
  changedFiles?: unknown
  /** Optional review metadata; the current Rook kernel does not return it. */
  reviewerId?: unknown
  reviewedBy?: unknown
  reviewDecision?: unknown
  /** Optional check results; only checks actually carried are evaluated. */
  checks?: unknown
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function statusGate(value: unknown, status: string | undefined): GateCheckResult {
  const gate = 'status'
  if (status === undefined) {
    return {
      gate,
      passed: 'unknown',
      detail: value === undefined ? 'change request carries no status' : `unreadable status: ${String(value)}`
    }
  }
  if (status === 'approved') {
    return { gate, passed: true, detail: "status is 'approved'" }
  }
  if (status === 'rejected' || status === 'draft' || status === 'pending_review') {
    return { gate, passed: false, detail: `status is '${status}', not 'approved'` }
  }
  if (status === 'applied') {
    return { gate, passed: false, detail: "status is 'applied': applying again would duplicate the merge" }
  }
  return { gate, passed: 'unknown', detail: `unrecognised change-request status '${status}'` }
}

function reviewerDecisionGate(cr: ChangeRequestGateInput, status: string | undefined): GateCheckResult {
  const gate = 'reviewer_decision'
  const reviewer = nonEmptyString(cr.reviewerId) ?? nonEmptyString(cr.reviewedBy)

  if (cr.reviewDecision !== undefined) {
    const decision = nonEmptyString(cr.reviewDecision)?.toLowerCase()
    if (decision === undefined) {
      return { gate, passed: 'unknown', detail: 'review decision is unreadable' }
    }
    if (decision === 'approved' || decision === 'approve') {
      return { gate, passed: true, detail: reviewer ? `approved by ${reviewer}` : "decision recorded as 'approved'" }
    }
    if (decision === 'rejected' || decision === 'reject' || decision === 'changes_requested') {
      return { gate, passed: false, detail: reviewer ? `rejected by ${reviewer}` : "decision recorded as 'rejected'" }
    }
    return { gate, passed: 'unknown', detail: `unrecognised review decision '${decision}'` }
  }

  /* The kernel records a review decision by moving the CR status; there is no
     separate reviewer field in its record. An approved status is therefore the
     decision record itself, not a silent assumption. */
  if (status === 'approved' || status === 'applied') {
    return {
      gate,
      passed: true,
      detail: reviewer
        ? `approved by ${reviewer}`
        : `status '${status}' is the review decision the kernel records; no reviewer identity is carried`
    }
  }
  if (status === 'rejected') {
    return { gate, passed: false, detail: 'the change request was rejected' }
  }
  return {
    gate,
    passed: 'unknown',
    detail: status === undefined
      ? 'no reviewer decision is recorded'
      : `no reviewer decision is recorded (status '${status}')`
  }
}

function changedFilesGate(value: unknown): GateCheckResult {
  const gate = 'changed_files'
  if (value === undefined) {
    return { gate, passed: 'unknown', detail: 'change request carries no changed-files list' }
  }
  if (!Array.isArray(value)) {
    return { gate, passed: 'unknown', detail: 'changed-files value is not a list' }
  }
  const files = value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
  if (value.length === 0) {
    return { gate, passed: false, detail: 'changed-files list is empty: there is nothing to merge' }
  }
  if (files.length !== value.length) {
    return {
      gate,
      passed: 'unknown',
      detail: `${value.length - files.length} of ${value.length} changed-file entries are not non-empty strings`
    }
  }
  return { gate, passed: true, detail: `${files.length} file(s) changed` }
}

function checkStatusVerdict(status: string): GateVerdict {
  if (['pass', 'passed', 'ok', 'success', 'succeeded', 'green'].includes(status)) return true
  if (['fail', 'failed', 'failure', 'error', 'errored', 'red'].includes(status)) return false
  return 'unknown'
}

function checkGate(check: unknown, index: number): GateCheckResult {
  if (typeof check !== 'object' || check === null) {
    return { gate: `check:${index + 1}`, passed: 'unknown', detail: 'check entry is not an object' }
  }
  const record = check as Record<string, unknown>
  const name = nonEmptyString(record.name) ?? `#${index + 1}`
  const gate = `check:${name}`
  const detail = nonEmptyString(record.detail)

  const signals: GateVerdict[] = []
  const status = nonEmptyString(record.status)?.toLowerCase()
  if (status !== undefined) signals.push(checkStatusVerdict(status))
  if (typeof record.ok === 'boolean') signals.push(record.ok)
  if (typeof record.passed === 'boolean') signals.push(record.passed)

  /* Conservative combination: one failed signal wins over a passing one, and a
     signal that cannot be read keeps the check unknown rather than green. */
  const verdict: GateVerdict = signals.includes(false)
    ? false
    : signals.includes('unknown')
      ? 'unknown'
      : signals.includes(true)
        ? true
        : 'unknown'

  if (verdict === true) return { gate, passed: true, detail: detail ?? `check '${name}' passed` }
  if (verdict === false) return { gate, passed: false, detail: detail ?? `check '${name}' failed` }
  return {
    gate,
    passed: 'unknown',
    detail:
      detail ??
      (status !== undefined
        ? `check '${name}' reported '${status}' with no pass/fail result`
        : `check '${name}' carries no pass/fail result`)
  }
}

/**
 * Derives merge gates from one real change-request record. Gates cover the
 * status, the reviewer decision, the changed-file list, and every check the
 * record actually carries. Data that is absent or unreadable becomes an
 * `unknown` gate with the reason, never a pass.
 */
export function deriveChangeRequestGates(cr: ChangeRequestGateInput): GateCheckResult[] {
  const gates: GateCheckResult[] = []
  const status = nonEmptyString(cr.status)

  gates.push(statusGate(cr.status, status))
  gates.push(reviewerDecisionGate(cr, status))
  gates.push(changedFilesGate(cr.changedFiles))

  if (cr.checks !== undefined) {
    if (!Array.isArray(cr.checks)) {
      gates.push({ gate: 'checks', passed: 'unknown', detail: 'check results are not a list' })
    } else {
      cr.checks.forEach((check, index) => gates.push(checkGate(check, index)))
    }
  }

  return gates
}

/**
 * Evaluates one change-request record through the same merge gate used for
 * subagent contributions. The record is the only source of truth: a gate it
 * cannot satisfy is `unknown` and blocks.
 */
export function evaluateChangeRequestMerge(cr: ChangeRequestGateInput): GatedMergeDecision {
  const id = nonEmptyString(cr.id)
  const files = Array.isArray(cr.changedFiles)
    ? cr.changedFiles.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    : []
  return evaluateGatedMerge({
    agentId: id ? `rook:${id}` : 'rook:change-request',
    branchOrSlice: nonEmptyString(cr.targetBranch) ?? 'unknown',
    filesChanged: files,
    gates: deriveChangeRequestGates(cr)
  })
}
