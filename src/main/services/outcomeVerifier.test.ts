import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GoalGraph } from './goalGraph'
import {
  DEFAULT_MAX_CONTINUATIONS,
  HARD_MAX_CONTINUATIONS,
  OutcomeVerifier,
  OutcomeVerifierError,
  defaultCommandRunner,
  type CommandRunResult
} from './outcomeVerifier'
import * as snapshots from './snapshots'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

function setup(opts?: { maxContinuations?: number; runner?: (cmd: string) => Promise<CommandRunResult> }) {
  const root = mkdtempSync(join(tmpdir(), 'si-outcome-'))
  const workspaceRoot = join(root, 'workspace')
  mkdirSync(workspaceRoot, { recursive: true })
  const goals = new GoalGraph({ rootDir: join(root, 'goals') })
  const verifier = new OutcomeVerifier({
    rootDir: join(root, 'verification'),
    goalGraph: goals,
    workspaceRoot,
    ...(opts?.maxContinuations !== undefined ? { maxContinuations: opts.maxContinuations } : {}),
    ...(opts?.runner ? { commandRunner: opts.runner } : {})
  })
  return { root, workspaceRoot, goals, verifier }
}

const fileCriterion = { id: 'f1', description: 'Report exists', kind: 'file-exists' as const, target: 'report.md' }

describe('verifyOutcome', () => {
  it('passes a file-exists criterion by hashing the real file, and marks the goal achieved', async () => {
    const { goals, verifier, workspaceRoot } = setup()
    writeFileSync(join(workspaceRoot, 'report.md'), 'hello report', 'utf8')
    const goal = await goals.createGoal({ title: 'Report', outcomeCriteria: [fileCriterion] })
    const record = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'worker-1',
      verifierSessionId: 'verifier-1'
    })
    expect(record.overall).toBe('pass')
    expect(record.results).toHaveLength(1)
    expect(record.results[0]).toMatchObject({ criterionId: 'f1', result: 'pass' })
    expect(record.results[0]?.evidence?.hash).toBe(sha('hello report'))
    expect(record.evidenceHashes).toMatchObject({ f1: sha('hello report') })
    expect(record.continuation).toBeNull()
    expect((await goals.getGoal(goal.id))?.status).toBe('achieved')
  })

  it('fails a missing file and issues a continuation naming the remaining criterion', async () => {
    const { goals, verifier } = setup()
    const goal = await goals.createGoal({ title: 'Report', outcomeCriteria: [fileCriterion] })
    const record = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'worker-1',
      verifierSessionId: 'verifier-1'
    })
    expect(record.overall).toBe('fail')
    expect(record.results[0]?.result).toBe('fail')
    expect(record.continuation?.goalId).toBe(goal.id)
    expect(record.continuation?.remainingCriteria.map((c) => c.id)).toEqual(['f1'])
    expect(record.continuation?.failures[0]?.criterionId).toBe('f1')
    expect(record.continuation?.prompt).toContain('f1')
  })

  it('refuses self-verification: verifier id must differ from worker id', async () => {
    const { goals, verifier } = setup()
    const goal = await goals.createGoal({ title: 'Report', outcomeCriteria: [fileCriterion] })
    await expect(
      verifier.verifyOutcome({ goalId: goal.id, workerSessionId: 'same', verifierSessionId: 'same' })
    ).rejects.toBeInstanceOf(OutcomeVerifierError)
    await expect(
      verifier.verifyOutcome({ goalId: goal.id, workerSessionId: 'w', verifierSessionId: '  ' })
    ).rejects.toThrow(/verifier/)
  })

  it('judges command criteria by exit code and expected output, via the injected runner', async () => {
    const runner = async (cmd: string): Promise<CommandRunResult> =>
      cmd.includes('ok-cmd')
        ? { exitCode: 0, stdout: 'all passed', stderr: '' }
        : { exitCode: 1, stdout: 'boom', stderr: 'err' }
    const { goals, verifier } = setup({ runner })
    const goal = await goals.createGoal({
      title: 'Cmds',
      outcomeCriteria: [
        { id: 'c-ok', description: 'ok cmd', kind: 'command', target: 'ok-cmd', expected: 'passed' },
        { id: 'c-bad', description: 'bad cmd', kind: 'test', target: 'bad-cmd' }
      ]
    })
    const record = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      approveCommand: async () => true
    })
    expect(record.results.map((r) => [r.criterionId, r.result])).toEqual([
      ['c-ok', 'pass'],
      ['c-bad', 'fail']
    ])
    expect(record.results[0]?.evidence?.hash).toBe(sha('all passed'))
    expect(record.overall).toBe('fail')
  })

  it('judges supplied command output itself (exit code is not taken on trust)', async () => {
    const { goals, verifier } = setup()
    const goal = await goals.createGoal({
      title: 'Cmds',
      outcomeCriteria: [{ id: 'c1', description: 'cmd', kind: 'command', target: 'make check' }]
    })
    const bad = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      evidence: { commandOutputs: { c1: { exitCode: 2, stdout: 'no', stderr: '' } } }
    })
    expect(bad.results[0]?.result).toBe('fail')

    /* An absent exit code is not success: the claim proves nothing. */
    const unproven = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      evidence: { commandOutputs: { c1: { stdout: 'looks fine' } } }
    })
    expect(unproven.results[0]?.result).toBe('inconclusive')
    expect(unproven.results[0]?.note).toMatch(/no numeric exit code/)

    const missing = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      evidence: { commandOutputs: {} },
      maxContinuations: 5
    })
    // No supplied output and no runner result for this criterion name: the
    // default runner runs "make check"; either way it must not pass on a claim.
    expect(missing.results[0]?.result).not.toBe('pass')
  })

  it('manual criteria need an explicit reviewer verdict; a missing verdict is inconclusive', async () => {
    const { goals, verifier } = setup()
    const goal = await goals.createGoal({
      title: 'Manual',
      outcomeCriteria: [{ id: 'm1', description: 'Tone reviewed', kind: 'manual' }]
    })
    const none = await verifier.verifyOutcome({ goalId: goal.id, workerSessionId: 'w', verifierSessionId: 'v' })
    expect(none.overall).toBe('inconclusive')
    expect(none.results[0]?.result).toBe('inconclusive')
    expect(none.continuation?.remainingCriteria.map((c) => c.id)).toEqual(['m1'])

    const judged = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      evidence: { verdicts: [{ criterionId: 'm1', result: 'pass', note: 'tone is right' }] }
    })
    expect(judged.overall).toBe('pass')
    expect(judged.results[0]?.evidence?.summary).toContain('tone is right')
  })

  it('a goal with no criteria can never pass', async () => {
    const { goals, verifier } = setup()
    const goal = await goals.createGoal({ title: 'Bare' })
    const record = await verifier.verifyOutcome({ goalId: goal.id, workerSessionId: 'w', verifierSessionId: 'v' })
    expect(record.overall).toBe('inconclusive')
    expect(record.results).toEqual([])
    expect(record.continuation).toBeNull()
  })

  it('stops issuing continuations at the cap and marks the outcome blocked', async () => {
    const { goals, verifier } = setup({ maxContinuations: 2 })
    const goal = await goals.createGoal({ title: 'Report', outcomeCriteria: [fileCriterion] })
    const run = () =>
      verifier.verifyOutcome({ goalId: goal.id, workerSessionId: 'w', verifierSessionId: 'v' })
    const first = await run()
    const second = await run()
    const third = await run()
    expect(first.continuation).not.toBeNull()
    expect(second.continuation).not.toBeNull()
    expect(first.maxContinuations).toBe(2)
    expect(third.overall).toBe('blocked')
    expect(third.continuation).toBeNull()
    expect(third.blockedReason).toContain('2')
    expect((await goals.getGoal(goal.id))?.status).toBe('active')
  })

  it('clamps a requested continuation cap to the hard cap', async () => {
    const { goals, verifier } = setup()
    const goal = await goals.createGoal({
      title: 'Report',
      outcomeCriteria: [fileCriterion],
      maxContinuations: 999
    })
    const record = await verifier.verifyOutcome({ goalId: goal.id, workerSessionId: 'w', verifierSessionId: 'v' })
    expect(record.maxContinuations).toBe(HARD_MAX_CONTINUATIONS)
    expect(DEFAULT_MAX_CONTINUATIONS).toBe(3)
  })

  it('persists records across instances and rejects unknown goals', async () => {
    const { root, goals, verifier, workspaceRoot } = setup()
    const goal = await goals.createGoal({ title: 'Report', outcomeCriteria: [fileCriterion] })
    await verifier.verifyOutcome({ goalId: goal.id, workerSessionId: 'w', verifierSessionId: 'v' })
    const reopened = new OutcomeVerifier({
      rootDir: join(root, 'verification'),
      goalGraph: goals,
      workspaceRoot
    })
    const list = await reopened.listVerifications(goal.id)
    expect(list).toHaveLength(1)
    expect((await reopened.latestVerification(goal.id))?.goalId).toBe(goal.id)
    await expect(
      verifier.verifyOutcome({ goalId: 'goal_missing', workerSessionId: 'w', verifierSessionId: 'v' })
    ).rejects.toThrow(/No goal/)
  })
})

describe('command approval gate (shell class)', () => {
  const commandCriterion = { id: 'c1', description: 'run the check', kind: 'command' as const, target: 'echo hi' }

  it('never runs a command criterion without an approval decision', async () => {
    const calls: string[] = []
    const runner = async (cmd: string): Promise<CommandRunResult> => {
      calls.push(cmd)
      return { exitCode: 0, stdout: 'ok', stderr: '' }
    }
    const { goals, verifier } = setup({ runner })
    const goal = await goals.createGoal({ title: 'Approved only', outcomeCriteria: [commandCriterion] })

    /* No approval channel at all: fail closed, the runner is untouched. */
    const noChannel = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v'
    })
    expect(noChannel.results[0]?.result).toBe('inconclusive')
    expect(noChannel.results[0]?.note).toMatch(/approval channel/)
    expect(calls).toEqual([])

    /* A person said no (or the ask lapsed): same refusal. */
    const refused = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      approveCommand: async () => false
    })
    expect(refused.results[0]?.result).toBe('inconclusive')
    expect(refused.results[0]?.note).toMatch(/not approved/)
    expect(calls).toEqual([])

    /* Approved: exactly then does the command run. */
    const approved = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      approveCommand: async () => true
    })
    expect(approved.results[0]?.result).toBe('pass')
    expect(calls).toEqual(['echo hi'])
  })

  it('treats a failing approval channel as a refusal, never a pass', async () => {
    const calls: string[] = []
    const runner = async (): Promise<CommandRunResult> => {
      calls.push('ran')
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    const { goals, verifier } = setup({ runner })
    const goal = await goals.createGoal({
      title: 'Broken approval',
      outcomeCriteria: [{ id: 'c1', description: 'test', kind: 'test', target: 'npm test' }]
    })
    const record = await verifier.verifyOutcome({
      goalId: goal.id,
      workerSessionId: 'w',
      verifierSessionId: 'v',
      approveCommand: async () => {
        throw new Error('approval surface unavailable')
      }
    })
    expect(record.results[0]?.result).toBe('inconclusive')
    expect(calls).toEqual([])
  })

  it('the default runner refuses a blocked command before any process is spawned', async () => {
    const result = await defaultCommandRunner('format C:', process.cwd())
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toMatch(/blocked/i)
  })
})

describe('one-instance wiring', () => {
  it('refuses to be constructed without the shared Goal Graph', () => {
    expect(() => new OutcomeVerifier({} as never)).toThrow(/Goal Graph/)
  })
})

describe('workspace change gate', () => {
  it('writes nothing until a human approves and merges; then applies exactly the recorded writes', async () => {
    const { verifier, workspaceRoot } = setup()
    const proposal = await verifier.proposeWorkspaceChange({
      title: 'Add notes',
      proposerId: 'agent-1',
      workspaceRoot,
      files: [{ path: 'notes/out.md', content: 'merged content' }]
    })
    expect(proposal.status).toBe('proposed')
    expect(proposal.diffSummary).toContain('notes/out.md')
    expect(existsSync(join(workspaceRoot, 'notes/out.md'))).toBe(false)

    await expect(verifier.mergeWorkspaceChange(proposal.id, { approverId: 'human-1' })).rejects.toThrow(
      /approved/
    )
    await expect(
      verifier.approveWorkspaceChange(proposal.id, { approverId: 'agent-1' })
    ).rejects.toThrow(/proposer|differ/)
    await verifier.approveWorkspaceChange(proposal.id, { approverId: 'human-1' })
    const merged = await verifier.mergeWorkspaceChange(proposal.id, { approverId: 'human-1' })
    expect(merged.status).toBe('merged')
    expect(readFileSync(join(workspaceRoot, 'notes/out.md'), 'utf8')).toBe('merged content')
    expect(merged.mergeResult?.hashes['notes/out.md']).toBe(sha('merged content'))
    await expect(verifier.mergeWorkspaceChange(proposal.id, { approverId: 'human-1' })).rejects.toThrow(/already|merged/)
  })

  it('rejects traversal paths and lets a human reject without writing', async () => {
    const { verifier, workspaceRoot } = setup()
    await expect(
      verifier.proposeWorkspaceChange({
        title: 'Escape',
        proposerId: 'agent-1',
        workspaceRoot,
        files: [{ path: '../outside.md', content: 'x' }]
      })
    ).rejects.toThrow(/outside|inside/)
    const proposal = await verifier.proposeWorkspaceChange({
      title: 'Drop me',
      proposerId: 'agent-1',
      workspaceRoot,
      files: [{ path: 'drop.md', content: 'x' }]
    })
    const rejected = await verifier.rejectWorkspaceChange(proposal.id, {
      approverId: 'human-1',
      reason: 'not wanted'
    })
    expect(rejected.status).toBe('rejected')
    expect(rejected.decidedBy).toBe('human-1')
    expect(existsSync(join(workspaceRoot, 'drop.md'))).toBe(false)
    await expect(verifier.mergeWorkspaceChange(proposal.id, { approverId: 'human-1' })).rejects.toThrow()
  })

  it('brackets merged writes with snapshot guard/markApplied when a snapshot task is named', async () => {
    const { verifier, workspaceRoot } = setup()
    const taskId = `outcome-merge-${Date.now()}`
    const proposal = await verifier.proposeWorkspaceChange({
      title: 'Snapshotted write',
      proposerId: 'agent-1',
      workspaceRoot,
      snapshotTaskId: taskId,
      files: [{ path: 'snap.md', content: 'v1' }]
    })
    await verifier.approveWorkspaceChange(proposal.id, { approverId: 'human-1' })
    await verifier.mergeWorkspaceChange(proposal.id, { approverId: 'human-1' })
    const entries = await snapshots.list(taskId)
    expect(entries.some((e) => e.path.endsWith('snap.md'))).toBe(true)
    await snapshots.clear(taskId)
  })
})
