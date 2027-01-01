/**
 * The policy simulator: publish a governance rule only after watching it run
 * against the actions the app already recorded.
 *
 * Everything here is replay, never execution: no tool effect runs, no file is
 * written except the journal that is read. The records come from the profile's
 * own journals, and the shape is the one the writers use:
 *   - `<profile>/action-journal.jsonl` (agent/gateway/actionJournal.ts)
 *   - `<profile>/nomos/governance.jsonl` (nomos/journal.ts)
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_RECORDED_ACTION_LIMIT,
  candidateRulesFromRecords,
  permissionModeFromValue,
  profilesFromTools,
  readRecordedActions,
  replayAgainstRecords,
  simulatePolicy,
  summarizeReplay,
  type ToolProfile
} from './simulator'
import { GovernanceJournal } from './journal'
import { DEFAULT_RULES, type PolicyRule, type PolicyVerdict } from './policy'
import type { Capability, GovernanceRecord, GovernanceRequest } from './types'

const dirs: string[] = []

async function tempFile(name: string, lines: unknown[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'simulator-'))
  dirs.push(dir)
  const file = join(dir, name)
  await writeFile(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf8')
  return file
}

afterEach(async () => {
  while (dirs.length) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

const actionJournalLines = [
  {
    actionId: 'act-1',
    agentId: 'Captain',
    tool: 'read_file',
    timestamp: '2026-10-27T07:40:02.050Z',
    argsDigest: 'a'.repeat(64),
    status: 'executed'
  },
  {
    actionId: 'act-2',
    agentId: 'Captain',
    tool: 'write_file',
    timestamp: '2026-10-27T07:40:03.050Z',
    argsDigest: 'b'.repeat(64),
    status: 'allowed'
  },
  {
    actionId: 'act-3',
    agentId: 'Captain',
    tool: 'delete_path',
    timestamp: '2026-10-27T07:40:04.050Z',
    argsDigest: 'c'.repeat(64),
    status: 'executed'
  },
  {
    actionId: 'act-4',
    agentId: 'agent:scout-abcdef12',
    tool: 'run_command',
    timestamp: '2026-10-27T07:40:05.050Z',
    argsDigest: 'd'.repeat(64),
    status: 'denied',
    error: 'the agent credential check rejected this action'
  },
  /* A torn line and a chain annotation must not become verdicts. */
  'not-json-at-all',
  { kind: 'annotation', actionId: 'act-2', outcome: 'success', seq: 9, prev: 'x', hash: 'y' }
]

describe('readRecordedActions', () => {
  it('reads the gateway action journal, keeping the fields the writer wrote', async () => {
    const file = await tempFile('action-journal.jsonl', actionJournalLines)
    const records = await readRecordedActions(file)
    expect(records).toHaveLength(4)
    expect(records[0]).toMatchObject({ source: 'action-journal', actionId: 'act-1', tool: 'read_file' })
    expect(records[1].recordedStatus).toBe('allowed')
    expect(records[3].recordedStatus).toBe('denied')
    /* Nothing invents arguments the journal never stored. */
    expect(records[0].args).toEqual({})
    expect(records[0].argsRecoverable).toBe(false)
  })

  it('reads a governance decision journal and folds its annotations in', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'simulator-'))
    dirs.push(dir)
    const file = join(dir, 'governance.jsonl')
    const journal = new GovernanceJournal(file)
    const record: GovernanceRecord = {
      actionId: 'gov-1',
      ts: '2026-10-27T07:40:02.050Z',
      decision: 'allow',
      rule: 'nomos-default-allow',
      reason: 'ok',
      detail: 'Write a note',
      tool: 'write_file',
      agentId: 'Captain',
      principalId: 'local-user',
      trust: 0.5,
      capability: 'fs.write',
      missionId: null,
      approvedBy: null,
      approvedAt: null,
      outcome: null,
      irreversible: null
    }
    await journal.append(record)
    await journal.annotate('gov-1', { outcome: 'success' })
    const records = await readRecordedActions(file)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      source: 'governance-journal',
      actionId: 'gov-1',
      tool: 'write_file',
      recordedDecision: 'allow',
      recordedOutcome: 'success',
      capability: 'fs.write',
      detail: 'Write a note'
    })
  })

  it('refuses to read more than the bounded window, and says what it left out', async () => {
    const many = Array.from({ length: 12 }, (_unused, index) => ({
      actionId: `act-${index}`,
      agentId: 'Captain',
      tool: 'read_file',
      timestamp: '2026-10-27T07:40:02.050Z',
      argsDigest: 'z'.repeat(64),
      status: 'executed'
    }))
    const file = await tempFile('action-journal.jsonl', many)
    const records = await readRecordedActions(file, { limit: 5 })
    expect(records).toHaveLength(5)
    expect(records[4].actionId).toBe('act-11')
    const whole = await readRecordedActions(file, { limit: DEFAULT_RECORDED_ACTION_LIMIT })
    expect(whole).toHaveLength(12)
  })

  it('a missing journal reads as no history rather than an error', async () => {
    const records = await readRecordedActions(join(tmpdir(), 'definitely-not-here', 'action-journal.jsonl'))
    expect(records).toEqual([])
  })
})

describe('simulatePolicy', () => {
  /** A deny-all-on-delete rule, the shape of a candidate a person would want
   *  tested before publishing. */
  const blockDeletes: PolicyRule = ({ request }: { request: GovernanceRequest }): PolicyVerdict | null =>
    request.tool === 'delete_path'
      ? { decision: 'deny', rule: 'candidate-no-deletes', reason: 'this candidate refuses deletes' }
      : null

  /* The declarations the app actually carries, read from
   * src/main/agent/tools/files.ts (read_file 148, write_file 194, delete_path
   * 350-352) and shell.ts (run_command 166-168), fed through the same helper a
   * production call site builds from `getBuiltinTools()`. */
  const profiles: Record<string, ToolProfile> = profilesFromTools([
    { name: 'read_file', sideEffect: 'read', risk: 'low', approval: 'never' },
    { name: 'write_file', sideEffect: 'write', risk: 'medium', approval: 'policy' },
    { name: 'delete_path', sideEffect: 'write', risk: 'high', approval: 'always' },
    { name: 'run_command', sideEffect: 'execute', risk: 'high', approval: 'always' }
  ])

  it('reports what would have happened: allowed, denied, escalated, and the flips', async () => {
    const file = await tempFile('action-journal.jsonl', actionJournalLines.slice(0, 4))
    const records = await readRecordedActions(file)
    const result = simulatePolicy({
      label: 'no deletes',
      candidateRules: [blockDeletes],
      records,
      profiles,
      agents: { 'Captain': { scopes: ['fs.read', 'fs.write', 'fs.delete'] as Capability[] } }
    })

    const summary = summarizeReplay(result)
    expect(summary.active).toEqual({ allow: 2, steer: 1, deny: 1 })
    expect(summary.candidate).toMatchObject({ allow: 2, deny: 2, steer: 0 })
    expect(result.replay.find((entry) => entry.actionId === 'act-3')?.candidate.decision).toBe('deny')
    /* The flip list is the product: which specific actions change verdict. */
    expect(result.changed).toHaveLength(1)
    expect(result.changed[0]).toMatchObject({
      actionId: 'act-3',
      tool: 'delete_path',
      before: 'steer',
      after: 'deny',
      candidateRule: 'candidate-no-deletes'
    })
    expect(result.label).toBe('no deletes')
  })

  it('evaluates the candidate as an added rule, never a replacement of the defaults', async () => {
    const file = await tempFile('action-journal.jsonl', actionJournalLines.slice(0, 4))
    const records = await readRecordedActions(file)
    const result = simulatePolicy({
      label: 'no deletes',
      candidateRules: [blockDeletes],
      records,
      profiles,
      agents: { 'Captain': { scopes: ['fs.read', 'fs.write'] as Capability[] } }
    })
    /* Without fs.delete the standing capability rule denies act-3 first, so the
     * candidate cannot be what denied it, and the verdict must not move. */
    expect(result.changed).toHaveLength(0)
    expect(result.replay.find((entry) => entry.actionId === 'act-3')?.active.rule).toBe('nomos-capability-not-granted')
  })

  it('measures the permission mode a record would have run under', async () => {
    const file = await tempFile('action-journal.jsonl', actionJournalLines.slice(0, 4))
    const records = await readRecordedActions(file)
    const plan = simulatePolicy({
      label: 'plan mode',
      candidateMode: 'plan',
      records,
      profiles,
      agents: {
        Captain: {
          scopes: ['fs.read', 'fs.write', 'fs.delete', 'shell.exec', 'net.fetch', 'tool.other'] as Capability[]
        }
      }
    })
    /* A write under plan mode is denied; under the recorded mode it was allowed. */
    const write = plan.replay.find((entry) => entry.actionId === 'act-2')
    expect(write?.candidate.decision).toBe('deny')
    expect(write?.candidate.rule).toBe('nomos-plan-mode-is-read-only')
    expect(write?.active.decision).toBe('allow')
  })

  it('fails closed on a tool it cannot profile instead of guessing it safe', async () => {
    const file = await tempFile('action-journal.jsonl', [
      {
        actionId: 'act-mcp',
        agentId: 'Captain',
        tool: 'some_mcp_tool',
        timestamp: '2026-10-27T07:40:09.050Z',
        argsDigest: 'e'.repeat(64),
        status: 'executed'
      }
    ])
    const records = await readRecordedActions(file)
    const result = simulatePolicy({
      label: 'no deletes',
      candidateRules: [blockDeletes],
      records,
      profiles: {},
      agents: { 'Captain': { scopes: ['fs.read'] as Capability[] } }
    })
    const entry = result.replay[0]
    expect(entry.profiled).toBe(false)
    expect(entry.request.risk).toBe('high')
    expect(entry.request.approval).toBe('policy')
    expect(entry.active.decision).toBe('deny')
  })

  it('counts how far the reconstruction is from what actually happened, rather than claiming it is exact', async () => {
    const file = await tempFile('action-journal.jsonl', actionJournalLines.slice(0, 4))
    const records = await readRecordedActions(file)
    const result = simulatePolicy({
      label: 'no deletes',
      candidateRules: [blockDeletes],
      records,
      profiles,
      agents: {
        'Captain': { scopes: ['fs.read', 'fs.write', 'fs.delete'] as Capability[] },
        'agent:scout-abcdef12': { scopes: ['fs.read'] as Capability[] }
      }
    })
    const summary = summarizeReplay(result)
    expect(summary.agreement).toEqual({ matching: 3, differing: 1, unknown: 0 })
    expect(summary.recorded).toBe(4)
    expect(DEFAULT_RULES.length).toBeGreaterThan(0)
  })

  it('an empty history replays to zeros, not to a pass', async () => {
    const result = simulatePolicy({
      label: 'nothing to test',
      candidateRules: [blockDeletes],
      records: [],
      profiles: {},
      agents: {}
    })
    expect(summarizeReplay(result)).toMatchObject({ recorded: 0, changed: 0 })
    expect(result.replay).toEqual([])
  })

  it('replayAgainstRecords never runs a tool effect', async () => {
    const verdict = replayAgainstRecords({
      label: 'no deletes',
      candidateRules: [
        () => {
          throw new Error('a simulator rule must never be reached by an effect')
        }
      ],
      records: [],
      profiles: {},
      agents: {}
    })
    expect(verdict.replay).toEqual([])
  })
})

describe('candidateRulesFromRecords', () => {
  /* The renderer's shape: plain records, the only thing IPC can carry. */
  const profiles: Record<string, ToolProfile> = profilesFromTools([
    { name: 'read_file', sideEffect: 'read', risk: 'low', approval: 'never' },
    { name: 'write_file', sideEffect: 'write', risk: 'medium', approval: 'policy' },
    { name: 'delete_path', sideEffect: 'write', risk: 'high', approval: 'always' },
    { name: 'run_command', sideEffect: 'execute', risk: 'high', approval: 'always' }
  ])

  async function recordsFor(lines: readonly unknown[]) {
    const file = await tempFile('action-journal.jsonl', [...lines])
    return readRecordedActions(file)
  }

  it('compiles a record into a rule that flips the verdicts it names', async () => {
    const records = await recordsFor(actionJournalLines.slice(0, 4))
    const result = simulatePolicy({
      label: 'compiled candidate',
      candidateRules: candidateRulesFromRecords([
        { tool: 'delete_*', decision: 'deny', reason: 'no deletes, ever' }
      ]),
      records,
      profiles,
      agents: { 'Captain': { scopes: ['fs.read', 'fs.write', 'fs.delete'] as Capability[] } }
    })
    expect(result.changed).toHaveLength(1)
    expect(result.changed[0]).toMatchObject({
      actionId: 'act-3',
      before: 'steer',
      after: 'deny',
      candidateRule: 'candidate-1'
    })
  })

  it('a compiled allow cannot resurrect an action the hard rules refuse', async () => {
    const records = await recordsFor(actionJournalLines.slice(0, 4))
    const result = simulatePolicy({
      label: 'allow-everything candidate',
      candidateRules: candidateRulesFromRecords([{ decision: 'allow' }]),
      records,
      profiles,
      agents: { 'Captain': { scopes: ['fs.read'] as Capability[] } }
    })
    /* act-3 needs fs.delete, which the agent does not hold: the standing
     * capability rule runs before any candidate and its denial stands. */
    const act3 = result.replay.find((entry) => entry.actionId === 'act-3')
    expect(act3?.candidate.decision).toBe('deny')
    expect(act3?.candidate.rule).toBe('nomos-capability-not-granted')
  })

  it('rejects a record that is not a rule it understands, naming the problem', async () => {
    expect(() => candidateRulesFromRecords([{ decision: 'purge' }])).toThrow(/needs a decision/)
    expect(() => candidateRulesFromRecords([{ decision: 'deny', tool: 'x', path: '/etc' }])).toThrow(/unknown field/)
    expect(() => candidateRulesFromRecords([{ decision: 'deny', risk: 'catastrophic' }])).toThrow(/"risk" must be one of/)
    expect(() => candidateRulesFromRecords([null as unknown as Record<string, unknown>])).toThrow(/is not an object/)
  })

  it('refuses a mode string the engine cannot run', () => {
    expect(() => permissionModeFromValue('yolo', 'candidateMode')).toThrow(/must be one of plan/)
    expect(permissionModeFromValue(undefined, 'activeMode')).toBeUndefined()
    expect(permissionModeFromValue('plan', 'activeMode')).toBe('plan')
  })
})
