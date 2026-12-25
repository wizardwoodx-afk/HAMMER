import { describe, expect, it } from 'vitest'
import { IPC } from '@shared/ipc'
import { AGUI_LIMITS, mapAgUiCommand, parseAgUiCommand } from './index'

const ok = (mapping: ReturnType<typeof mapAgUiCommand>) => {
  if (!mapping.ok) throw new Error(`expected ok, got ${mapping.error.code}: ${mapping.error.message}`)
  return mapping.intents
}

describe('mapAgUiCommand: our commands onto existing preload methods', () => {
  it('sends and steers a message', () => {
    expect(ok(mapAgUiCommand({ type: 'SEND_MESSAGE', taskId: 't1', text: 'hello' }))).toEqual([
      { method: 'sendMessage', ipcChannel: IPC.taskSend, args: [{ taskId: 't1', text: 'hello' }] }
    ])
    expect(ok(mapAgUiCommand({ type: 'STEER', taskId: 't1', text: 'go left' }))).toEqual([
      { method: 'steerTask', ipcChannel: IPC.taskSteer, args: [{ taskId: 't1', text: 'go left' }] }
    ])
  })

  it('maps approvals, including always and question answers', () => {
    expect(
      ok(
        mapAgUiCommand({
          type: 'RESOLVE_APPROVAL',
          approvalId: 'ap1',
          approved: true,
          always: true
        })
      )
    ).toEqual([
      {
        method: 'respondApproval',
        ipcChannel: IPC.approvalRespond,
        args: [{ id: 'ap1', approved: true, always: true }]
      }
    ])
    expect(
      ok(
        mapAgUiCommand({
          type: 'RESOLVE_APPROVAL',
          approvalId: 'ap1',
          approved: true,
          answer: 'Yes'
        })
      )[0].args
    ).toEqual([{ id: 'ap1', approved: true, answer: 'Yes' }])
    expect(
      ok(mapAgUiCommand({ type: 'RESOLVE_APPROVAL', approvalId: 'ap1', approved: false }))[0].args
    ).toEqual([{ id: 'ap1', approved: false }])
  })

  it('refuses an answer attached to a denial', () => {
    const mapping = mapAgUiCommand({
      type: 'RESOLVE_APPROVAL',
      approvalId: 'ap1',
      approved: false,
      answer: 'Yes'
    })
    expect(mapping).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
  })

  it('maps cancel, resume and retry to the task lifecycle methods', () => {
    expect(ok(mapAgUiCommand({ type: 'CANCEL', taskId: 't1' }))).toEqual([
      { method: 'stopTask', ipcChannel: IPC.taskStop, args: ['t1'] }
    ])
    expect(ok(mapAgUiCommand({ type: 'RESUME', taskId: 't1' }))).toEqual([
      { method: 'resumeTask', ipcChannel: IPC.taskResume, args: ['t1'] }
    ])
    expect(ok(mapAgUiCommand({ type: 'RETRY', taskId: 't1' }))).toEqual([
      { method: 'retryTask', ipcChannel: IPC.taskRetry, args: ['t1'] }
    ])
  })

  it('maps a state patch onto updateTask, and refuses an empty or unknown one', () => {
    expect(
      ok(
        mapAgUiCommand({
          type: 'SET_STATE',
          taskId: 't1',
          patch: { permissionMode: 'plan', title: 'Renamed' }
        })
      )
    ).toEqual([
      {
        method: 'updateTask',
        ipcChannel: IPC.taskUpdate,
        args: [{ taskId: 't1', permissionMode: 'plan', title: 'Renamed' }]
      }
    ])
    expect(mapAgUiCommand({ type: 'SET_STATE', taskId: 't1', patch: {} })).toMatchObject({
      ok: false,
      error: { code: 'agui/invalid-command' }
    })
    expect(
      mapAgUiCommand({ type: 'SET_STATE', taskId: 't1', patch: { folders: ['/etc'] } })
    ).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
  })
})

describe('mapAgUiCommand: AG-UI run input', () => {
  it('forwards resume, state and the newest user message in that order', () => {
    const mapping = mapAgUiCommand({
      type: 'RUN_INPUT',
      input: {
        threadId: 'task:t1',
        runId: 'run-9',
        resume: [
          { interruptId: 'approval:ap1', status: 'resolved', payload: { approved: true } }
        ],
        state: { permissionMode: 'auto', someAgentState: { kept: true } },
        messages: [
          { id: 'm1', role: 'user', content: 'older question' },
          { id: 'm2', role: 'assistant', content: 'older answer' },
          { id: 'm3', role: 'user', content: 'newest question' }
        ],
        forwardedProps: { anything: true }
      }
    })
    expect(ok(mapping).map((intent) => intent.method)).toEqual([
      'respondApproval',
      'updateTask',
      'sendMessage'
    ])
    expect(ok(mapping)[2].args).toEqual([{ taskId: 't1', text: 'newest question' }])
  })

  it('cancels an interrupt the client let go', () => {
    expect(
      ok(
        mapAgUiCommand({
          type: 'RUN_INPUT',
          input: {
            threadId: 'task:t1',
            resume: [{ interruptId: 'approval:ap1', status: 'cancelled' }]
          }
        })
      )[0].args
    ).toEqual([{ id: 'ap1', approved: false }])
  })

  it('refuses a run input with nothing to forward, a bad thread or a bad state field', () => {
    expect(
      mapAgUiCommand({ type: 'RUN_INPUT', input: { threadId: 'task:t1' } })
    ).toMatchObject({ ok: false, error: { code: 'agui/unsupported-command' } })
    expect(
      mapAgUiCommand({ type: 'RUN_INPUT', input: { threadId: 'task:' } })
    ).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
    expect(
      mapAgUiCommand({
        type: 'RUN_INPUT',
        input: { threadId: 'task:t1', state: { permissionMode: 'root' } }
      })
    ).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
    expect(
      mapAgUiCommand({
        type: 'RUN_INPUT',
        input: { threadId: 'task:t1', messages: [{ role: 'user', content: '   ' }] }
      })
    ).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
  })
})

describe('mapAgUiCommand: refusals', () => {
  it('refuses unknown command types with a typed error', () => {
    expect(mapAgUiCommand({ type: 'FROBNICATE' })).toEqual({
      ok: false,
      error: { code: 'agui/unknown-command', message: 'Unknown AG-UI command type: FROBNICATE' }
    })
  })

  it('refuses malformed envelopes', () => {
    for (const raw of [null, 'hello', 42, [], {}, { type: 42 }]) {
      expect(mapAgUiCommand(raw)).toMatchObject({
        ok: false,
        error: { code: 'agui/malformed-envelope' }
      })
    }
  })

  it('refuses a known command with a malformed body and names the field', () => {
    const mapping = mapAgUiCommand({ type: 'SEND_MESSAGE', taskId: 't1', text: 123456789 })
    expect(mapping).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
    if (mapping.ok) throw new Error('expected a refusal')
    expect(mapping.error.issues?.some((issue) => issue.path === 'text')).toBe(true)
    // The offending value is never echoed.
    expect(JSON.stringify(mapping.error)).not.toContain('123456789')
  })

  it('refuses an oversized command before parsing it', () => {
    const mapping = mapAgUiCommand({
      type: 'SEND_MESSAGE',
      taskId: 't1',
      text: 'x'.repeat(AGUI_LIMITS.maxCommandTextChars)
    })
    expect(mapping).toMatchObject({ ok: false, error: { code: 'agui/envelope-too-large' } })
  })

  it('refuses interrupts this bridge did not raise, and payloads it cannot answer', () => {
    expect(
      mapAgUiCommand({
        type: 'RESOLVE_INTERRUPT',
        interruptId: 'someone-else:1',
        status: 'resolved',
        payload: { approved: true }
      })
    ).toMatchObject({ ok: false, error: { code: 'agui/unknown-interrupt' } })
    expect(
      mapAgUiCommand({
        type: 'RESOLVE_INTERRUPT',
        interruptId: 'approval:ap1',
        status: 'resolved'
      })
    ).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
    expect(
      mapAgUiCommand({
        type: 'RESOLVE_INTERRUPT',
        interruptId: 'approval:ap1',
        status: 'resolved',
        payload: { colour: 'blue' }
      })
    ).toMatchObject({ ok: false, error: { code: 'agui/invalid-command' } })
  })

  it('exposes the same parse step on its own', () => {
    const parsed = parseAgUiCommand({ type: 'CANCEL', taskId: 't1' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.command).toEqual({ type: 'CANCEL', taskId: 't1' })
  })
})
