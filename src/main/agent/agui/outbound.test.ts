import { describe, expect, it } from 'vitest'
import type {
  ApprovalRequest,
  Artifact,
  BrowserState,
  StepRecord,
  SubagentRun,
  Task,
  TaskEvent
} from '@shared/types'
import {
  AGUI_LIMITS,
  encodeAgUiEvent,
  initialAgUiStreamState,
  mapAgUiCommand,
  resolveAgUiApproval,
  taskIdOf,
  toAgUiEvents,
  toAgUiSnapshot,
  type AgUiEvent
} from './index'

/* ── fixtures ─────────────────────────────────────────────────────────────── */

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Task one',
    objective: 'Do the thing',
    mode: 'chat',
    status: 'running',
    permissionMode: 'manual',
    folders: ['D:/work/secret-project'],
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:01.000Z',
    ...overrides
  }
}

function makeStep(overrides: Partial<StepRecord> = {}): StepRecord {
  return {
    id: 'step-1',
    tool: 'write_file',
    title: 'Write a file',
    status: 'running',
    callId: 'call-1',
    startedAt: '2026-01-01T00:00:02.000Z',
    ...overrides
  }
}

function makeArtifact(overrides: Partial<Artifact> = {}): Artifact {
  return {
    id: 'a1',
    name: 'report.md',
    relPath: 'artifacts/report.md',
    kind: 'document',
    size: 42,
    createdAt: '2026-01-01T00:00:03.000Z',
    ...overrides
  }
}

function makeBrowser(overrides: Partial<BrowserState> = {}): BrowserState {
  return {
    url: 'https://example.com/page',
    title: 'Example',
    updatedAt: '2026-01-01T00:00:04.000Z',
    ...overrides
  }
}

function makeSubagent(overrides: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: 's1',
    taskId: 't1',
    role: 'research',
    instruction: 'Read the repository',
    status: 'running',
    startedAt: '2026-01-01T00:00:05.000Z',
    ...overrides
  }
}

function makeApproval(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'ap1',
    taskId: 't1',
    tool: 'write_file',
    title: 'Write report.md',
    summary: 'Creates one file in the workspace.',
    risk: 'medium',
    allowAlways: true,
    createdAt: '2026-01-01T00:00:06.000Z',
    ...overrides
  }
}

function mapAll(inputs: Array<TaskEvent | ApprovalRequest>): AgUiEvent[] {
  let state = initialAgUiStreamState()
  const events: AgUiEvent[] = []
  for (const input of inputs) {
    const mapped = toAgUiEvents(input, state)
    events.push(...mapped.events)
    state = mapped.state
  }
  return events
}

const types = (events: AgUiEvent[]): string[] => events.map((event) => event.type)

/* ── coverage of the TaskEvent union ──────────────────────────────────────── */

describe('toAgUiEvents: every TaskEvent kind', () => {
  it('maps a task snapshot to a STATE_SNAPSHOT carrying task, plan, artifacts and browser', () => {
    const task = makeTask({
      plan: [{ id: 'p1', text: 'First', status: 'active' }],
      artifacts: [makeArtifact()],
      browser: makeBrowser()
    })
    const result = toAgUiEvents({ type: 'task', task })
    expect(types(result.events)).toEqual(['RUN_STARTED', 'STATE_SNAPSHOT'])
    const snapshot = result.events[1]
    if (snapshot.type !== 'STATE_SNAPSHOT') throw new Error('expected a snapshot')
    expect(snapshot.snapshot.task?.id).toBe('t1')
    expect(snapshot.snapshot.plan).toEqual([{ id: 'p1', text: 'First', status: 'active' }])
    expect(Object.keys(snapshot.snapshot.artifacts.a1 ?? {})).not.toContain('relPath')
    expect(snapshot.snapshot.browser?.url).toBe('https://example.com/page')
    // Workspace paths are not part of the projected state.
    expect(JSON.stringify(snapshot.snapshot)).not.toContain('secret-project')
  })

  it('maps a delta to TEXT_MESSAGE_START + TEXT_MESSAGE_CONTENT', () => {
    const { events } = toAgUiEvents({
      type: 'delta',
      taskId: 't1',
      messageId: 'm1',
      delta: 'Hello'
    })
    expect(types(events)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT'
    ])
    expect(events[2]).toMatchObject({ messageId: 'm1', delta: 'Hello' })
  })

  it('maps thinking to the REASONING family under its own message id', () => {
    const { events } = toAgUiEvents({
      type: 'thinking',
      taskId: 't1',
      messageId: 'm1',
      delta: 'Considering'
    })
    expect(types(events)).toEqual([
      'RUN_STARTED',
      'REASONING_START',
      'REASONING_MESSAGE_START',
      'REASONING_MESSAGE_CONTENT'
    ])
    expect(events[1]).toMatchObject({ messageId: 'reasoning:m1' })
    expect(events[3]).toMatchObject({ messageId: 'reasoning:m1', delta: 'Considering' })
  })

  it('maps status running to a RUN_STARTED and status error to a RUN_ERROR', () => {
    const running = toAgUiEvents({ type: 'status', taskId: 't1', status: 'running' })
    expect(types(running.events)).toEqual(['RUN_STARTED'])

    const errored = toAgUiEvents({ type: 'status', taskId: 't1', status: 'error', error: 'boom' })
    expect(types(errored.events)).toEqual(['RUN_STARTED', 'RUN_ERROR'])
    expect(errored.events[1]).toMatchObject({ message: 'boom', code: 'selfimpulse/task-error' })
  })

  it('maps status done to a terminal RUN_FINISHED', () => {
    const { events } = toAgUiEvents({ type: 'status', taskId: 't1', status: 'done' })
    expect(types(events)).toEqual(['RUN_STARTED', 'RUN_FINISHED'])
    expect(events[1]).toMatchObject({ result: { status: 'done' } })
  })

  it('maps artifact, browser, subagent and toast', () => {
    const artifact = toAgUiEvents({ type: 'artifact', taskId: 't1', artifact: makeArtifact() })
    expect(types(artifact.events)).toEqual(['RUN_STARTED', 'STATE_DELTA'])
    expect(artifact.events[1]).toMatchObject({
      delta: [{ op: 'add', path: '/artifacts/a1' }]
    })

    const browser = toAgUiEvents({ type: 'browser', taskId: 't1', browser: makeBrowser() })
    expect(types(browser.events)).toEqual(['STATE_DELTA'])
    expect(browser.events[0]).toMatchObject({ delta: [{ op: 'replace', path: '/browser' }] })

    const secretUrl = toAgUiEvents({
      type: 'browser',
      taskId: 't1',
      browser: makeBrowser({
        url: 'https://example.com/cb?access_token=abc123&page=1#token=zzz'
      })
    })
    const text = JSON.stringify(secretUrl.events)
    expect(text).not.toContain('abc123')
    expect(text).not.toContain('zzz')
    expect(text).toContain('page=1')

    const subagent = toAgUiEvents({ type: 'subagent', run: makeSubagent() })
    expect(types(subagent.events)).toEqual(['RUN_STARTED', 'STATE_DELTA'])
    expect(subagent.events[1]).toMatchObject({
      delta: [{ op: 'add', path: '/subagents/s1' }]
    })

    const toast = toAgUiEvents({
      type: 'toast',
      level: 'error',
      message: 'key sk-abcdefghijklmnopqrstuvwxyz012345 leaked',
      taskId: 't1'
    })
    expect(types(toast.events)).toEqual(['CUSTOM'])
    expect(toast.events[0]).toMatchObject({ name: 'selfimpulse.toast' })
    expect(JSON.stringify(toast.events[0])).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345')
  })
})

/* ── ordering and ids ────────────────────────────────────────────────────── */

describe('toAgUiEvents: ordering and ids', () => {
  it('keeps one run open across text, reasoning and a second text delta, then closes in order', () => {
    const inputs: TaskEvent[] = [
      { type: 'delta', taskId: 't1', messageId: 'm1', delta: 'Answer' },
      { type: 'thinking', taskId: 't1', messageId: 'm1', delta: 'Why' },
      { type: 'delta', taskId: 't1', messageId: 'm1', delta: ' more' },
      { type: 'status', taskId: 't1', status: 'done' }
    ]
    const events = mapAll(inputs)
    expect(types(events)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'REASONING_START',
      'REASONING_MESSAGE_START',
      'REASONING_MESSAGE_CONTENT',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'REASONING_MESSAGE_END',
      'REASONING_END',
      'RUN_FINISHED'
    ])
    const started = events[0]
    expect(started).toMatchObject({ threadId: 'task:t1', runId: 'run:t1' })
    const finished = events[events.length - 1]
    expect(finished).toMatchObject({ threadId: 'task:t1', runId: 'run:t1' })
    // Every text content event names the same message, and the reasoning ones
    // name the reasoning id, never the answer's.
    for (const event of events) {
      if (event.type === 'TEXT_MESSAGE_CONTENT') expect(event.messageId).toBe('m1')
      if (event.type === 'REASONING_MESSAGE_CONTENT') expect(event.messageId).toBe('reasoning:m1')
    }
  })

  it('splits an oversized delta into ordered chunks that rejoin to the original', () => {
    const delta = 'x'.repeat(AGUI_LIMITS.maxTextDeltaChars * 2 + 5)
    const { events } = toAgUiEvents({ type: 'delta', taskId: 't1', messageId: 'm1', delta })
    const content = events.filter(
      (event): event is Extract<AgUiEvent, { type: 'TEXT_MESSAGE_CONTENT' }> =>
        event.type === 'TEXT_MESSAGE_CONTENT'
    )
    expect(content).toHaveLength(3)
    expect(content.map((event) => event.delta).join('')).toBe(delta)
  })

  it('starts a new run generation after a terminal event', () => {
    let state = initialAgUiStreamState()
    state = toAgUiEvents({ type: 'delta', taskId: 't1', messageId: 'm1', delta: 'one' }, state).state
    state = toAgUiEvents({ type: 'status', taskId: 't1', status: 'done' }, state).state
    const resumed = toAgUiEvents(
      { type: 'delta', taskId: 't1', messageId: 'm2', delta: 'two' },
      state
    )
    expect(resumed.events[0]).toMatchObject({
      type: 'RUN_STARTED',
      threadId: 'task:t1',
      runId: 'run:t1:2'
    })
  })

  it('never emits two runs interleaved when the stream switches task', () => {
    const events = mapAll([
      { type: 'delta', taskId: 't1', messageId: 'm1', delta: 'a' },
      { type: 'delta', taskId: 't2', messageId: 'm2', delta: 'b' }
    ])
    expect(types(events)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'RUN_FINISHED',
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT'
    ])
  })

  it('takes a reconnect snapshot of the current state', () => {
    const mapped = toAgUiEvents({ type: 'artifact', taskId: 't1', artifact: makeArtifact() })
    const snapshot = toAgUiSnapshot(mapped.state)
    expect(snapshot.type).toBe('STATE_SNAPSHOT')
    expect(Object.keys(snapshot.snapshot.artifacts)).toEqual(['a1'])
  })

  it('names the task every event belongs to', () => {
    expect(taskIdOf({ type: 'task', task: makeTask() })).toBe('t1')
    expect(taskIdOf({ type: 'subagent', run: makeSubagent() })).toBe('t1')
    expect(taskIdOf({ type: 'toast', level: 'info', message: 'hi', taskId: 't1' })).toBe('t1')
    expect(taskIdOf({ type: 'toast', level: 'info', message: 'hi' })).toBeNull()
    expect(taskIdOf(makeApproval())).toBe('t1')
  })
})

/* ── tool calls from steps ───────────────────────────────────────────────── */

describe('toAgUiEvents: tool calls from step records', () => {
  it('seeds finished history, then reports start/args and end/result once', () => {
    const old = makeStep({ id: 'old', callId: 'call-old', status: 'ok' })
    const active = makeStep({
      id: 'active',
      callId: 'call-active',
      tool: 'write_file',
      args: { path: 'a.ts', apiKey: 'sk-abcdefghijklmnopqrstuvwxyz012345' }
    })
    let state = initialAgUiStreamState()
    const first = toAgUiEvents({ type: 'task', task: makeTask({ steps: [old] }) }, state)
    state = first.state
    expect(types(first.events)).toEqual(['RUN_STARTED', 'STATE_SNAPSHOT'])

    const second = toAgUiEvents(
      { type: 'task', task: makeTask({ steps: [old, active] }) },
      state
    )
    state = second.state
    expect(types(second.events)).toEqual(['TOOL_CALL_START', 'TOOL_CALL_ARGS'])

    const finished = toAgUiEvents(
      {
        type: 'task',
        task: makeTask({
          steps: [{ ...active, status: 'ok', output: 'wrote 10 lines' }]
        })
      },
      state
    )
    expect(types(finished.events)).toEqual(['TOOL_CALL_END', 'TOOL_CALL_RESULT'])
    const args = second.events[1]
    expect(args.type).toBe('TOOL_CALL_ARGS')
    if (args.type === 'TOOL_CALL_ARGS') {
      expect(args.delta).toContain('[redacted]')
      expect(args.delta).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345')
    }
  })

  it('ends a tool call whose step a rewind removed, without inventing a result', () => {
    let state = initialAgUiStreamState()
    state = toAgUiEvents(
      { type: 'task', task: makeTask({ steps: [makeStep()] }) },
      state
    ).state
    const cut = toAgUiEvents({ type: 'task', task: makeTask({ steps: [] }) }, state)
    expect(types(cut.events)).toEqual(['TOOL_CALL_END'])
  })
})

/* ── approvals ──────────────────────────────────────────────────────────── */

describe('toAgUiEvents: approvals', () => {
  it('raises an interrupt and resumes through an AG-UI resume entry', () => {
    const approval = makeApproval()
    const raised = toAgUiEvents(approval)
    expect(types(raised.events)).toEqual(['RUN_STARTED', 'STATE_DELTA', 'CUSTOM', 'RUN_FINISHED'])
    const custom = raised.events[2]
    expect(custom).toMatchObject({ name: 'selfimpulse.approval_request' })
    const finished = raised.events[3]
    if (finished.type !== 'RUN_FINISHED') throw new Error('expected RUN_FINISHED')
    expect(finished.outcome).toMatchObject({
      type: 'interrupt',
      interrupts: [{ id: 'approval:ap1', reason: 'tool_call' }]
    })

    const answered = mapAgUiCommand({
      type: 'RESOLVE_INTERRUPT',
      interruptId: 'approval:ap1',
      status: 'resolved',
      payload: { approved: true }
    })
    expect(answered).toEqual({
      ok: true,
      intents: [
        {
          method: 'respondApproval',
          ipcChannel: 'approval:respond',
          args: [{ id: 'ap1', approved: true }]
        }
      ]
    })

    const settled = resolveAgUiApproval(raised.state, 'ap1')
    expect(types(settled.events)).toEqual(['STATE_DELTA'])
    expect(settled.state.state.approvals).toEqual({})
  })

  it('offers a question as input_required and answers it as text', () => {
    const raised = toAgUiEvents(
      makeApproval({ tool: 'clarify', options: ['Yes', 'No'] })
    )
    const custom = raised.events.find((event) => event.type === 'CUSTOM')
    expect(custom).toMatchObject({
      value: { interrupt: { reason: 'input_required' } }
    })
    const answered = mapAgUiCommand({
      type: 'RESOLVE_INTERRUPT',
      interruptId: 'approval:ap1',
      status: 'resolved',
      payload: { answer: 'Yes' }
    })
    expect(answered).toEqual({
      ok: true,
      intents: [
        {
          method: 'respondApproval',
          ipcChannel: 'approval:respond',
          args: [{ id: 'ap1', approved: true, answer: 'Yes' }]
        }
      ]
    })
  })

  it('never carries approval details, review content or the grant folder', () => {
    const { events } = toAgUiEvents(
      makeApproval({
        details: 'THE SECRET FILE BODY',
        grantFolder: 'D:/private',
        review: {
          kind: 'diff',
          path: 'src/secret.ts',
          added: 2,
          removed: 1,
          truncated: false,
          lines: [{ sign: '+', text: 'SECRET DIFF LINE' }]
        },
        summary: 'key sk-abcdefghijklmnopqrstuvwxyz012345'
      })
    )
    const text = JSON.stringify(events)
    expect(text).not.toContain('THE SECRET FILE BODY')
    expect(text).not.toContain('SECRET DIFF LINE')
    expect(text).not.toContain('D:/private')
    expect(text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345')
    expect(text).toContain('"kind":"diff"')
  })

  it('republishing an escalation updates the interrupt without opening a second run', () => {
    const first = toAgUiEvents(makeApproval())
    const again = toAgUiEvents(
      makeApproval({ risk: 'high', escalation: {
        requiredRole: 'admin',
        dualApproval: true,
        requiredApprovers: 2,
        state: 'pending',
        decisions: [],
        reason: 'High risk'
      } }),
      first.state
    )
    expect(types(again.events)).toEqual(['STATE_DELTA', 'CUSTOM'])
  })
})

/* ── state deltas ───────────────────────────────────────────────────────── */

describe('toAgUiEvents: state deltas', () => {
  it('emits a deterministic plan delta when a later snapshot changes the plan', () => {
    let state = initialAgUiStreamState()
    state = toAgUiEvents(
      { type: 'task', task: makeTask({ plan: [{ id: 'p1', text: 'One', status: 'pending' }] }) },
      state
    ).state
    const changed = toAgUiEvents(
      { type: 'task', task: makeTask({ plan: [{ id: 'p1', text: 'One', status: 'done' }] }) },
      state
    )
    const delta = changed.events.find((event) => event.type === 'STATE_DELTA')
    expect(delta).toMatchObject({
      delta: [
        {
          op: 'replace',
          path: '/plan',
          value: [{ id: 'p1', text: 'One', status: 'done' }]
        }
      ]
    })
  })

  it('updates the task status in place when a status event arrives after a snapshot', () => {
    let state = toAgUiEvents({ type: 'task', task: makeTask() }).state
    const mapped = toAgUiEvents(
      { type: 'status', taskId: 't1', status: 'waiting' },
      state
    )
    expect(mapped.events).toMatchObject([
      { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/task/status', value: 'waiting' }] }
    ])
    state = mapped.state
    expect(state.state.task?.status).toBe('waiting')
  })

  it('is deterministic: the same event sequence maps to the same envelopes', () => {
    const inputs: Array<TaskEvent | ApprovalRequest> = [
      { type: 'task', task: makeTask({ plan: [{ id: 'p1', text: 'One', status: 'active' }] }) },
      { type: 'delta', taskId: 't1', messageId: 'm1', delta: 'Hello' },
      { type: 'thinking', taskId: 't1', messageId: 'm1', delta: 'Hmm' },
      { type: 'artifact', taskId: 't1', artifact: makeArtifact() },
      { type: 'browser', taskId: 't1', browser: makeBrowser() },
      { type: 'subagent', run: makeSubagent() },
      { type: 'toast', level: 'info', message: 'hi', taskId: 't1' },
      makeApproval(),
      { type: 'status', taskId: 't1', status: 'done' }
    ]
    expect(mapAll(inputs)).toEqual(mapAll(inputs))
  })

  it('validates every emitted envelope against the wire schema', () => {
    const events = mapAll([
      { type: 'task', task: makeTask({ plan: [{ id: 'p1', text: 'One', status: 'active' }] }) },
      { type: 'delta', taskId: 't1', messageId: 'm1', delta: 'Hello' },
      { type: 'thinking', taskId: 't1', messageId: 'm1', delta: 'Hmm' },
      { type: 'artifact', taskId: 't1', artifact: makeArtifact() },
      { type: 'browser', taskId: 't1', browser: makeBrowser() },
      { type: 'subagent', run: makeSubagent() },
      { type: 'toast', level: 'success', message: 'hi', taskId: 't1' },
      makeApproval(),
      { type: 'status', taskId: 't1', status: 'error', error: 'boom' }
    ])
    expect(events.length).toBeGreaterThan(10)
    for (const event of events) {
      const encoded = encodeAgUiEvent(event)
      if (!encoded.ok) throw new Error(`rejected ${event.type}: ${encoded.error.message}`)
      expect(JSON.parse(encoded.data)).toMatchObject({ type: event.type })
    }
  })
})
