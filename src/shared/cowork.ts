/**
 * SI-MODE/1 — the integration contract every mode implements.
 *
 * The mode id is `co-work`. Times are ISO-8601 UTC at the boundaries. Ids are
 * opaque and mode-prefixed; a path is never an authority. The engine owns the
 * execution episode; the mode owns everything around it.
 */

export const COWORK_MODE_ID = 'co-work'

export const COWORK_SCHEMA_VERSION = 1 as const

export type CoworkTaskState =
  | 'draft'
  | 'scoped'
  | 'planned'
  | 'waiting-input'
  | 'waiting-approval'
  | 'waiting-dependency'
  | 'queued'
  | 'running'
  | 'verifying'
  | 'completed'
  | 'partial'
  | 'unknown'
  | 'blocked'
  | 'failed'
  | 'cancelled'

export interface CoworkSecurityContext {
  id: string
  mode: typeof COWORK_MODE_ID
  principalId: string
  workspaceId: string
  organizationId?: string
  policyVersion: string
}

/** Where a piece of input came from. Admission reads this, never the prose. */
export type CoworkAdmissionKind = 'request' | 'opportunity' | 'context-only'

export interface CoworkAdmission {
  kind: CoworkAdmissionKind
  /** True when the source is authenticated and its origin may carry authority. */
  authenticated: boolean
  origin: string
  /** A context-only input can never raise the authority of a mandate. */
  grantsAuthority: boolean
  dedupKey: string
}

export interface CoworkConstraint {
  id: string
  label: string
  /** The operations this constraint permits. Empty means none. */
  allowedOperations: string[]
  maxRuns: number
  expiresAt: string
}

export interface CoworkMandate {
  id: string
  caseId: string
  /** The principal the mandate was granted to. */
  ownerId: string
  purpose: string
  scope: string[]
  allowedOperations: string[]
  limits: { maxRuns: number; maxTokens?: number; maxCostUnits?: number }
  approvalRequired: boolean
  policyVersion: string
  issuedAt: string
  expiresAt: string
  revokedAt?: string
  revokedReason?: string
}

export interface CoworkCase {
  schemaVersion: typeof COWORK_SCHEMA_VERSION
  id: string
  mode: typeof COWORK_MODE_ID
  contextId: string
  ownerId: string
  goal: string
  constraints: string[]
  successCriteria: string[]
  state: CoworkTaskState
  revision: number
  createdAt: string
  updatedAt: string
  /** The case this one waits on, when it waits on one. */
  dependsOn?: string[]
  mandateId?: string
  processId?: string
  /** The engine episode that is doing the work, if one is running. */
  runId?: string
  /** Why the case is in the state it is in, in one sentence a person can read. */
  note?: string
}

export interface CoworkEvidence {
  id: string
  caseId: string
  kind: 'artifact' | 'read-back' | 'approval' | 'policy' | 'log'
  label: string
  /** A stable reference: a file hash, a record id, an approval id. */
  reference: string
  source?: string
  /** The success criterion this evidence supports, when the producer knows it.
   *  Evidence without one is general evidence: it never verifies a criterion. */
  criterionId?: string
  /** verified | inferred | unavailable | unknown — never a bare "done". */
  status: 'verified' | 'inferred' | 'unavailable' | 'unknown'
  createdAt: string
  /** False when the evidence may no longer be trusted at read time. */
  fresh: boolean
}

export interface CoworkOutcome {
  schemaVersion: typeof COWORK_SCHEMA_VERSION
  taskId: string
  runId?: string
  status: 'verified' | 'partial' | 'failed' | 'unknown' | 'needs-human'
  evidenceIds: string[]
  unresolved: string[]
  createdAt: string
}

/* ---------- the engine seam ---------- */

export interface CoworkEngineRunRequest {
  schemaVersion: typeof COWORK_SCHEMA_VERSION
  taskId: string
  contextId: string
  mandateId: string
  harnessVersion: string
  prompt: string
  workspaceRef: string
  capabilityIds: string[]
  budgetRef?: string
  correlationId: string
}

export interface CoworkEngineRunHandle {
  runId: string
  taskId: string
  engineSessionId: string
  acceptedAt: string
}

export interface CoworkEngineEvent {
  schemaVersion: typeof COWORK_SCHEMA_VERSION
  eventId: string
  runId: string
  sequence: number
  kind: string
  occurredAt: string
  payload: unknown
}

/* ---------- the process model (signature 1) ---------- */

export interface CoworkWorkflowStep {
  id: string
  title: string
  /** Where in the source the obligation came from. */
  citation: { sourceId: string; sourceVersion: string; quote: string }
  role?: string
  requiredEvidence: string[]
  approval?: { required: boolean; threshold?: string; role?: string }
  completionPredicate?: string
  dependsOn: string[]
  status: 'draft' | 'review' | 'active' | 'done' | 'blocked'
}

export interface CoworkWorkflow {
  id: string
  name: string
  sourceId: string
  sourceVersion: string
  steps: CoworkWorkflowStep[]
  /** Obligations the compiler could not resolve. A workflow with any of these
   *  may not be activated. */
  ambiguities: { id: string; clause: string; reason: string }[]
  compiledAt: string
  status: 'draft' | 'review' | 'active' | 'retired'
}

/* ---------- the rehearsal lab (signature 2) ---------- */

export interface CoworkLabRun {
  id: string
  workflowId: string
  candidateId: string
  /** The failure that was injected. */
  injected: string
  outcome: 'verified' | 'partial' | 'failed' | 'unknown' | 'needs-human' | 'blocked'
  interventions: number
  costUnits: number
  latencyMs: number
  /** Safety invariants that held. A candidate that breaks one is rejected even
   *  when the judge prefers it. */
  safetyHeld: boolean
  evidence: string[]
}

/* ---------- the completion passport (signature 3) ---------- */

export interface CoworkPassport {
  id: string
  caseId: string
  goal: string
  criteria: { id: string; text: string; status: 'verified' | 'inferred' | 'unavailable' | 'unknown' }[]
  approvals: { id: string; role: string; decidedAt: string }[]
  identity: { principalId: string; policyVersion: string }
  artifacts: { name: string; hash: string }[]
  generatedAt: string
  unresolved: string[]
  /** Who may read this. An empty list means the case's own scope. */
  audience: string[]
  redacted: boolean
}

/* ---------- projections for the UI ---------- */

export interface CoworkQueueEntry {
  case: CoworkCase
  owner: string
  mandateState: 'active' | 'expired' | 'revoked' | 'none'
  evidenceCount: number
  outcomeStatus?: CoworkOutcome['status']
}

export interface CoworkWorkspace {
  workspaceId: string
  identity: string
  policyVersion: string
  organization?: string
  serviceHealth: 'ok' | 'degraded' | 'unavailable'
}

/* ---------- the shapes the host exchanges with the mode ---------- */

export interface CoworkCaseDetail {
  case: CoworkCase
  evidence: CoworkEvidence[]
  outcome?: CoworkOutcome
  mandate?: CoworkMandate
}

export interface CoworkCreateCaseInput {
  goal: string
  constraints?: string[]
  successCriteria?: string[]
  ownerId: string
  workspaceId: string
  organizationId?: string
  policyVersion: string
  admissionKind?: 'request' | 'opportunity' | 'context-only'
  authenticated?: boolean
  origin?: string
  folders?: string[]
  providerId?: string
  model?: string
  mandateMinutes?: number
}

export interface CoworkEvidenceInput {
  caseId: string
  kind: CoworkEvidence['kind']
  label: string
  reference: string
  status: CoworkEvidence['status']
  source?: string
  criterionId?: string
}

export interface CoworkRehearseInput {
  workflowId: string
  candidate: {
    id: string
    name: string
    stepIds: string[]
    extraSteps: string[]
  }
  failure:
    | 'missing-document'
    | 'conflicting-record'
    | 'stale-approval'
    | 'rate-limit'
    | 'outage'
    | 'duplicate-event'
    | 'revoked-role'
    | 'ambiguous-timeout'
}

export interface CoworkRehearsalReport {
  runs: CoworkLabRun[]
  recommended?: string
  rejected: { candidateId: string; reason: string }[]
}
