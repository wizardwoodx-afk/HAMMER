/**
 * RewindGuard contract: the static classification table (read-only,
 * reversible file writes with snapshot targets, irreversible send and
 * shell actions, obvious read-only shell commands, conservative
 * unknowns, and irreversible verbs beating a declared read side
 * effect), the compensation registry changing a gated write to
 * compensable/compensate-first, record/timeline ordering with an
 * injected clock, and an honest reverse-chronological revert plan.
 * Pure in-memory; no filesystem touched.
 */
import { describe, expect, it } from 'vitest'
import { RewindGuard, RewindGuardError, classifyAction } from './rewindGuard'

function makeGuard(): RewindGuard {
  return new RewindGuard({ now: () => new Date('2026-01-01T00:00:00.000Z') })
}

describe('classifyAction: read-only tools', () => {
  it('runs read/search/fetch-style tools as read-only', () => {
    for (const tool of ['read_file', 'list_directory', 'web_search', 'fetch_url', 'get_status', 'navigate_page', 'search_notes']) {
      expect(classifyAction({ tool, args: { path: 'x.txt' } }), tool).toMatchObject({
        tool,
        reversibility: 'read-only',
        gate: 'run'
      })
    }
  })
})

describe('classifyAction: reversible file writes', () => {
  it('extracts the snapshot target from path-like args', () => {
    expect(
      classifyAction({ tool: 'write_file', args: { path: 'notes/a.txt', content: 'hi' } })
    ).toMatchObject({
      reversibility: 'reversible',
      gate: 'run',
      snapshotTarget: 'notes/a.txt'
    })
    expect(
      classifyAction({ tool: 'edit_file', args: { filePath: 'notes/b.txt' } })
    ).toMatchObject({ reversibility: 'reversible', gate: 'run', snapshotTarget: 'notes/b.txt' })
    expect(
      classifyAction({ tool: 'create_file', args: { filepath: 'notes/c.txt' } })
    ).toMatchObject({ reversibility: 'reversible', gate: 'run', snapshotTarget: 'notes/c.txt' })
    expect(
      classifyAction({ tool: 'save_file', args: { target: 'notes/d.txt' } })
    ).toMatchObject({ reversibility: 'reversible', gate: 'run', snapshotTarget: 'notes/d.txt' })
  })

  it('is reversible without a snapshot target when no path arg is present', () => {
    const classification = classifyAction({ tool: 'write_file', args: { content: 'hi' } })
    expect(classification).toMatchObject({ reversibility: 'reversible', gate: 'run' })
    expect(classification.snapshotTarget).toBeUndefined()
  })
})

describe('classifyAction: irreversible actions', () => {
  it('gates send/email/message/post/pay actions on a human', () => {
    for (const tool of ['send_email', 'send_message', 'post_update', 'pay_invoice', 'submit_form']) {
      expect(classifyAction({ tool }), tool).toMatchObject({
        reversibility: 'irreversible',
        gate: 'approve'
      })
    }
  })

  it('gates shell execution on a human', () => {
    expect(
      classifyAction({ tool: 'shell_exec', args: { command: 'rm -rf build' } })
    ).toMatchObject({ reversibility: 'irreversible', gate: 'approve' })
    expect(classifyAction({ tool: 'bash' })).toMatchObject({
      reversibility: 'irreversible',
      gate: 'approve'
    })
  })

  it('treats obvious read-only shell commands as read-only', () => {
    for (const command of ['git status', 'git log --oneline -5', 'git diff', 'ls -la', 'cat notes.txt', 'pwd', 'whoami']) {
      expect(
        classifyAction({ tool: 'run_command', args: { command } }),
        command
      ).toMatchObject({ reversibility: 'read-only', gate: 'run' })
    }
  })

  it('does not call a compound shell command read-only', () => {
    expect(
      classifyAction({ tool: 'shell_exec', args: { command: 'cat notes.txt && rm notes.txt' } })
    ).toMatchObject({ reversibility: 'irreversible', gate: 'approve' })
  })

  it('classifies a pure file delete as irreversible (no registry in the static table)', () => {
    expect(
      classifyAction({ tool: 'delete_file', args: { path: 'notes/old.txt' } })
    ).toMatchObject({
      reversibility: 'irreversible',
      gate: 'approve',
      snapshotTarget: 'notes/old.txt'
    })
  })

  it('lets irreversible verbs win over a declared read side effect', () => {
    expect(classifyAction({ tool: 'send_email', sideEffect: 'read' })).toMatchObject({
      reversibility: 'irreversible',
      gate: 'approve'
    })
    expect(
      classifyAction({ tool: 'shell_exec', sideEffect: 'read', args: { command: 'rm notes.txt' } })
    ).toMatchObject({ reversibility: 'irreversible', gate: 'approve' })
  })
})

describe('classifyAction: unknown tools', () => {
  it('is conservative for an unknown write tool', () => {
    expect(classifyAction({ tool: 'frobnicate', sideEffect: 'write' })).toMatchObject({
      reversibility: 'compensable',
      gate: 'approve'
    })
  })

  it('is conservative for an unknown tool with no declared side effect', () => {
    expect(classifyAction({ tool: 'frobnicate' })).toMatchObject({
      reversibility: 'compensable',
      gate: 'approve'
    })
  })

  it('honours a declared read side effect for an unknown tool', () => {
    expect(classifyAction({ tool: 'frobnicate', sideEffect: 'read' })).toMatchObject({
      reversibility: 'read-only',
      gate: 'run'
    })
  })
})

describe('compensation registry', () => {
  it('changes a gated delete to compensable/compensate-first, unlike the pure table', () => {
    const guard = makeGuard()
    guard.registerCompensation('delete_file', 'restore_file', 'Restore the deleted file.')

    expect(
      guard.classify({ tool: 'delete_file', args: { path: 'notes/old.txt' } })
    ).toMatchObject({
      reversibility: 'compensable',
      gate: 'compensate-first',
      compensationTool: 'restore_file',
      snapshotTarget: 'notes/old.txt'
    })
    // The pure static table has no registry and still gates.
    expect(
      classifyAction({ tool: 'delete_file', args: { path: 'notes/old.txt' } })
    ).toMatchObject({ reversibility: 'irreversible', gate: 'approve' })
    expect(guard.compensationFor('delete_file')).toBe('restore_file')
    expect(guard.compensationFor('write_file')).toBeUndefined()
  })

  it('changes a conservative unknown write via a prefix pattern to compensate-first', () => {
    const guard = makeGuard()
    guard.registerCompensation('custom_*', 'custom_undo', 'Undo a custom action.')

    expect(
      guard.classify({ tool: 'custom_frobnicate', sideEffect: 'write' })
    ).toMatchObject({
      reversibility: 'compensable',
      gate: 'compensate-first',
      compensationTool: 'custom_undo'
    })
    expect(guard.compensationFor('custom_frobnicate')).toBe('custom_undo')
  })

  it('never downgrades a send action, even with a compensation registered', () => {
    const guard = makeGuard()
    guard.registerCompensation('send_email', 'send_retraction', 'Send a follow-up correction.')

    expect(guard.classify({ tool: 'send_email' })).toMatchObject({
      reversibility: 'irreversible',
      gate: 'approve'
    })
  })

  it('rejects empty pattern or compensation tool', () => {
    const guard = makeGuard()
    expect(() => guard.registerCompensation('', 'restore_file', 'x')).toThrow(RewindGuardError)
    expect(() => guard.registerCompensation('delete_file', ' ', 'x')).toThrow(RewindGuardError)
  })
})

describe('record and timeline', () => {
  it('appends classified records with increasing seq and injected timestamps', () => {
    const guard = makeGuard()
    const first = guard.record('task-1', { tool: 'read_file', args: { path: 'a.txt' } })
    const second = guard.record(
      'task-1',
      { tool: 'write_file', args: { path: 'notes/a.txt', content: 'hi' } },
      'first edit'
    )
    const third = guard.record('task-1', { tool: 'send_email' })

    expect(first).toMatchObject({ seq: 1, reversibility: 'read-only', gate: 'run' })
    expect(second).toMatchObject({
      seq: 2,
      reversibility: 'reversible',
      gate: 'run',
      snapshotTarget: 'notes/a.txt',
      note: 'first edit'
    })
    expect(third).toMatchObject({ seq: 3, reversibility: 'irreversible', gate: 'approve' })
    expect(second.at).toBe('2026-01-01T00:00:00.000Z')

    const timeline = guard.timeline('task-1')
    expect(timeline.map((record) => record.seq)).toEqual([1, 2, 3])
    expect(timeline.map((record) => record.tool)).toEqual(['read_file', 'write_file', 'send_email'])
    expect(guard.timeline('other-task')).toEqual([])
  })

  it('throws RewindGuardError for an empty taskId', () => {
    const guard = makeGuard()
    expect(() => guard.record('', { tool: 'read_file' })).toThrow(RewindGuardError)
    expect(() => guard.record('   ', { tool: 'read_file' })).toThrow(RewindGuardError)
    expect(() => guard.timeline('')).toThrow(RewindGuardError)
    expect(() => guard.planRevert('')).toThrow(/taskId/)
  })
})

describe('planRevert', () => {
  it('plans newest-first, skips read-only, and is honest about irreversibles', () => {
    const guard = makeGuard()
    guard.registerCompensation('delete_file', 'restore_file', 'Restore the deleted file.')
    guard.record('task-9', { tool: 'read_file', args: { path: 'a.txt' } })
    guard.record('task-9', { tool: 'write_file', args: { path: 'notes/a.txt' } })
    guard.record('task-9', { tool: 'delete_file', args: { path: 'notes/old.txt' } })
    guard.record('task-9', { tool: 'send_email' })

    const plan = guard.planRevert('task-9')
    expect(plan.map((step) => step.seq)).toEqual([4, 3, 2])
    expect(plan.map((step) => step.action)).toEqual([
      'cannot-undo',
      'run-compensation',
      'restore-snapshot'
    ])
    expect(plan[0]).toMatchObject({ tool: 'send_email', reversibility: 'irreversible' })
    expect(plan[0]?.detail).toContain('requires human follow-up, not rollback')
    expect(plan[1]?.detail).toContain('restore_file')
    expect(plan[2]?.detail).toContain('notes/a.txt')
  })

  it('stops at uptoSeq when given', () => {
    const guard = makeGuard()
    guard.record('task-10', { tool: 'read_file', args: { path: 'a.txt' } })
    guard.record('task-10', { tool: 'write_file', args: { path: 'notes/a.txt' } })
    guard.record('task-10', { tool: 'send_email' })

    expect(guard.planRevert('task-10', 2).map((step) => step.seq)).toEqual([2])
    expect(guard.planRevert('task-10', 1)).toEqual([])
    expect(guard.planRevert('unknown-task')).toEqual([])
  })

  it('reports a snapshot-less reversible write as cannot-undo', () => {
    const guard = makeGuard()
    guard.record('task-11', { tool: 'write_file', args: { content: 'hi' } })

    const plan = guard.planRevert('task-11')
    expect(plan).toHaveLength(1)
    expect(plan[0]).toMatchObject({ action: 'cannot-undo', reversibility: 'reversible' })
    expect(plan[0]?.detail).toContain('snapshot')
  })

  it('treats declared no-side-effect control tools as read-only, but strong verbs still win', () => {
    expect(classifyAction({ tool: 'exit_plan_mode', sideEffect: 'none' }).reversibility).toBe('read-only')
    expect(classifyAction({ tool: 'exit_plan_mode', sideEffect: 'none' }).gate).toBe('run')
    expect(classifyAction({ tool: 'send_email', sideEffect: 'none' }).reversibility).toBe('irreversible')
  })

  it('caps the per-task timeline while keeping seq monotonic', () => {
    const guard = new RewindGuard({
      now: () => new Date('2026-01-01T00:00:00.000Z'),
      maxRecordsPerTask: 2
    })
    guard.record('task-cap', { tool: 'read_file' })
    guard.record('task-cap', { tool: 'read_file' })
    guard.record('task-cap', { tool: 'read_file' })
    const fourth = guard.record('task-cap', { tool: 'read_file' })
    expect(fourth.seq).toBe(4)
    expect(guard.timeline('task-cap').map((r) => r.seq)).toEqual([3, 4])
    expect(guard.stats().trackedActions).toBe(2)
  })

  it('rejects an invalid cap and records nothing when the clock is invalid', () => {
    expect(() => new RewindGuard({ maxRecordsPerTask: 0 })).toThrow(RewindGuardError)
    const guard = new RewindGuard({ now: () => new Date(Number.NaN) })
    expect(() => guard.record('task-clock', { tool: 'read_file' })).toThrow(RewindGuardError)
    expect(guard.timeline('task-clock')).toEqual([])
  })

  it('reports a compensable action without a registered tool as cannot-undo', () => {
    const guard = makeGuard()
    guard.record('task-12', { tool: 'frobnicate', sideEffect: 'write' })

    const plan = guard.planRevert('task-12')
    expect(plan).toHaveLength(1)
    expect(plan[0]).toMatchObject({ action: 'cannot-undo', reversibility: 'compensable' })
    expect(plan[0]?.detail).toContain('No compensation tool is registered')
  })
})
