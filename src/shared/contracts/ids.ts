/**
 * SelfImpulse — branded identifiers.
 *
 * Every entity in the system carries a prefixed, sortable, collision-resistant
 * identifier. The prefix travels with the id so logs, receipts and event
 * envelopes are self-describing.
 */

declare const __brand: unique symbol
type Brand<T, B extends string> = T & { readonly [__brand]: B }

export type CoworkerId = Brand<string, 'CoworkerId'>
export type SessionId = Brand<string, 'SessionId'>
export type TurnId = Brand<string, 'TurnId'>
export type MessageId = Brand<string, 'MessageId'>
export type DeliveryId = Brand<string, 'DeliveryId'>
export type TaskId = Brand<string, 'TaskId'>
export type SubagentRunId = Brand<string, 'SubagentRunId'>
export type WakeId = Brand<string, 'WakeId'>
export type ReceiptId = Brand<string, 'ReceiptId'>
export type ChainId = Brand<string, 'ChainId'>
export type RunId = Brand<string, 'RunId'>
export type ConnectorId = Brand<string, 'ConnectorId'>
export type ChannelRoomId = Brand<string, 'ChannelRoomId'>
export type EnvelopeId = Brand<string, 'EnvelopeId'>
export type WorkspaceId = Brand<string, 'WorkspaceId'>
export type RoutineId = Brand<string, 'RoutineId'>
export type TriggerId = Brand<string, 'TriggerId'>
export type ApprovalId = Brand<string, 'ApprovalId'>
export type ReservationId = Brand<string, 'ReservationId'>
export type ToolCallId = Brand<string, 'ToolCallId'>
export type ArtifactId = Brand<string, 'ArtifactId'>
export type DebateId = Brand<string, 'DebateId'>
export type GoalId = Brand<string, 'GoalId'>
export type IssueId = Brand<string, 'IssueId'>
export type KeyId = Brand<string, 'KeyId'>
export type McpServerId = Brand<string, 'McpServerId'>
export type McpConnectionId = Brand<string, 'McpConnectionId'>
export type BrowserProfileId = Brand<string, 'BrowserProfileId'>
export type TakeoverId = Brand<string, 'TakeoverId'>
export type TerminalId = Brand<string, 'TerminalId'>
export type SearchQueryId = Brand<string, 'SearchQueryId'>
export type CapabilityId = Brand<string, 'CapabilityId'>
export type CheckpointId = Brand<string, 'CheckpointId'>
export type InitiativeId = Brand<string, 'InitiativeId'>
export type WatchId = Brand<string, 'WatchId'>
export type NudgeId = Brand<string, 'NudgeId'>
export type CallId = Brand<string, 'CallId'>
export type DepartmentId = Brand<string, 'DepartmentId'>
export type PositionId = Brand<string, 'PositionId'>
export type SkillId = Brand<string, 'SkillId'>
export type HazardReportId = Brand<string, 'HazardReportId'>
export type SovereignRunId = Brand<string, 'SovereignRunId'>
export type SagaStepId = Brand<string, 'SagaStepId'>
export type LoopAlertId = Brand<string, 'LoopAlertId'>
export type GrammarVerdictId = Brand<string, 'GrammarVerdictId'>
export type GraphId = Brand<string, 'GraphId'>
export type SuspensionId = Brand<string, 'SuspensionId'>
export type A11ySnapshotId = Brand<string, 'A11ySnapshotId'>
export type BatchId = Brand<string, 'BatchId'>
export type VisionId = Brand<string, 'VisionId'>
export type SandboxRunId = Brand<string, 'SandboxRunId'>
export type PolicyTraceId = Brand<string, 'PolicyTraceId'>
export type EscalationId = Brand<string, 'EscalationId'>
export type VotingRoundId = Brand<string, 'VotingRoundId'>
export type FactId = Brand<string, 'FactId'>
export type NoteId = Brand<string, 'NoteId'>
export type EntityId = Brand<string, 'EntityId'>
export type LessonId = Brand<string, 'LessonId'>
export type ProcedureId = Brand<string, 'ProcedureId'>
export type SkillProposalId = Brand<string, 'SkillProposalId'>
export type SkillRunId = Brand<string, 'SkillRunId'>
export type OutcomeId = Brand<string, 'OutcomeId'>
export type FleetNodeId = Brand<string, 'FleetNodeId'>
export type ShadowFindingId = Brand<string, 'ShadowFindingId'>
export type RedTeamReportId = Brand<string, 'RedTeamReportId'>
export type LauncherCommandId = Brand<string, 'LauncherCommandId'>

export type AnyId =
  | CoworkerId
  | SessionId
  | TurnId
  | MessageId
  | DeliveryId
  | TaskId
  | SubagentRunId
  | WakeId
  | ReceiptId
  | ChainId
  | RunId
  | ConnectorId
  | ChannelRoomId
  | EnvelopeId
  | WorkspaceId
  | RoutineId
  | TriggerId
  | ApprovalId
  | ReservationId
  | ToolCallId
  | ArtifactId
  | DebateId
  | GoalId
  | IssueId
  | KeyId
  | McpServerId
  | McpConnectionId
  | BrowserProfileId
  | TakeoverId
  | TerminalId
  | SearchQueryId
  | CapabilityId
  | CheckpointId
  | InitiativeId
  | WatchId
  | NudgeId
  | CallId
  | DepartmentId
  | PositionId
  | SkillId
  | HazardReportId
  | SovereignRunId
  | SagaStepId
  | LoopAlertId
  | GrammarVerdictId
  | GraphId
  | SuspensionId
  | A11ySnapshotId
  | BatchId
  | VisionId
  | SandboxRunId
  | PolicyTraceId
  | EscalationId
  | VotingRoundId
  | FactId
  | NoteId
  | EntityId
  | LessonId
  | ProcedureId
  | SkillProposalId
  | SkillRunId
  | OutcomeId
  | FleetNodeId
  | ShadowFindingId
  | RedTeamReportId
  | LauncherCommandId

export type IdPrefix =
  | 'cwk'
  | 'ses'
  | 'trn'
  | 'msg'
  | 'dlv'
  | 'tsk'
  | 'sub'
  | 'wak'
  | 'rct'
  | 'chn'
  | 'run'
  | 'con'
  | 'room'
  | 'env'
  | 'wsp'
  | 'rt'
  | 'trg'
  | 'apv'
  | 'res'
  | 'tc'
  | 'art'
  | 'deb'
  | 'goal'
  | 'iss'
  | 'key'
  | 'mcp'
  | 'mcpc'
  | 'bpf'
  | 'tko'
  | 'term'
  | 'sq'
  | 'cap'
  | 'ckp'
  | 'ini'
  | 'wtc'
  | 'ndg'
  | 'cld'
  | 'dep'
  | 'pos'
  | 'skl'
  | 'hzb'
  | 'srun'
  | 'sag'
  | 'lop'
  | 'grm'
  | 'grf'
  | 'sus'
  | 'a11'
  | 'bat'
  | 'vis'
  | 'sbx'
  | 'ptr'
  | 'esc'
  | 'vot'
  | 'fct'
  | 'nte'
  | 'ent'
  | 'lsn'
  | 'prd'
  | 'ssp'
  | 'skr'
  | 'otc'
  | 'fln'
  | 'shd'
  | 'red'
  | 'lnc'

const PREFIXES: readonly IdPrefix[] = [
  'cwk',
  'ses',
  'trn',
  'msg',
  'dlv',
  'tsk',
  'sub',
  'wak',
  'rct',
  'chn',
  'run',
  'con',
  'room',
  'env',
  'wsp',
  'rt',
  'trg',
  'apv',
  'res',
  'tc',
  'art',
  'deb',
  'goal',
  'iss',
  'key',
  'mcp',
  'mcpc',
  'bpf',
  'tko',
  'term',
  'sq',
  'cap',
  'ckp',
  'ini',
  'wtc',
  'ndg',
  'cld',
  'dep',
  'pos',
  'skl',
  'hzb',
  'srun',
  'sag',
  'lop',
  'grm',
  'grf',
  'sus',
  'a11',
  'bat',
  'vis',
  'sbx',
  'ptr',
  'esc',
  'vot',
  'fct',
  'nte',
  'ent',
  'lsn',
  'prd',
  'ssp',
  'skr',
  'otc',
  'fln',
  'shd',
  'red',
  'lnc'
]

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

/**
 * Time-ordered identifier: 10 chars of milliseconds-since-epoch in base31,
 * followed by `randomLen` chars of cryptographic randomness. Sortable by
 * creation time, unique across processes without coordination.
 */
export function newId<T extends AnyId>(prefix: IdPrefix, randomLen = 14): T {
  const now = Date.now()
  let ts = ''
  let t = now
  for (let i = 0; i < 10; i++) {
    ts = ALPHABET[t % 31] + ts
    t = Math.floor(t / 31)
  }
  let rnd = ''
  const bytes = new Uint8Array(randomLen)
  globalThis.crypto.getRandomValues(bytes)
  for (let i = 0; i < randomLen; i++) {
    rnd += ALPHABET[bytes[i] % 31]
  }
  return `${prefix}_${ts}${rnd}` as T
}

export function idPrefix(id: string): IdPrefix | null {
  const idx = id.indexOf('_')
  if (idx <= 0) return null
  const p = id.slice(0, idx) as IdPrefix
  return PREFIXES.includes(p) ? p : null
}

/**
 * Characters an id suffix may carry. Ids travel as file names (journals,
 * graphs, sagas key on `${runId}.json`), as map keys and as IPC arguments, so
 * the suffix is held to what is safe in all three: letters, digits, `_` and
 * `-` only. Without this, `isId('srun_../../evil', 'srun')` was true and every
 * path built from a validated id was a traversal sink.
 */
const ID_SUFFIX_PATTERN = /^[A-Za-z0-9_-]+$/

export function isId(value: unknown, prefix: IdPrefix): boolean {
  if (typeof value !== 'string' || !value.startsWith(prefix + '_')) return false
  if (value.length < prefix.length + 12) return false
  return ID_SUFFIX_PATTERN.test(value.slice(prefix.length + 1))
}

export function idTimestamp(id: string): number {
  const idx = id.indexOf('_')
  const ts = id.slice(idx + 1, idx + 11)
  let t = 0
  for (const ch of ts) {
    t = t * 31 + ALPHABET.indexOf(ch)
  }
  return t
}

export type IdFactory<T extends AnyId> = () => T
export function idFactory<T extends AnyId>(prefix: IdPrefix, randomLen = 14): IdFactory<T> {
  return () => newId<T>(prefix, randomLen)
}
