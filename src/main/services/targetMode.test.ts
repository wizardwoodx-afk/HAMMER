/**
 * Target mode: the directive grammar, the restart-safe record, and the stage
 * ladder derived from real sub-agent run records. Fixed timestamps keep the
 * attribution window deterministic.
 */
import { describe, expect, it } from 'vitest'
import type { ChatMessage, SubagentRun } from '@shared/types'
import {
  TARGET_CONTINUE,
  TARGET_PREP_MARKER,
  TARGET_STATE,
  applyTargetControl,
  createTargetRecord,
  deriveTargetStage,
  findTargetUserIndex,
  isTargetRecord,
  loadTargetRecord,
  observeTargetTurn,
  openTarget,
  parseTargetDirective,
  removeTargetState,
  renderTargetBrief,
  renderTargetProtocol,
  syncTargetRuns,
  targetModelHistory,
  targetRuns,
  upsertTargetState
} from './targetMode'

const OPENED = '2026-12-19T10:00:00.000Z'

function at(seconds: number): string {
  return new Date(Date.parse(OPENED) + seconds * 1000).toISOString()
}

function run(over: Partial<SubagentRun> & { id: string }): SubagentRun {
  return {
    taskId: 'task-1',
    role: 'research',
    instruction: 'look it up',
    status: 'running',
    startedAt: at(10),
    ...over
  }
}

function messages(): ChatMessage[] {
  return []
}

function visible(content: string): ChatMessage {
  return { id: `msg-${Math.random().toString(36).slice(2)}`, role: 'user', content, createdAt: OPENED }
}

describe('parseTargetDirective', () => {
  it('reads the target line and numbered criteria', () => {
    const directive = parseTargetDirective(
      '/target Build a dashboard for the sales data\n1. charts render\n2. filters work'
    )
    expect(directive).toEqual({
      target: 'Build a dashboard for the sales data',
      criteria: ['charts render', 'filters work']
    })
  })

  it('strips the prep protocol line instead of treating it as a criterion', () => {
    const directive = parseTargetDirective(
      `/target Ship the report\n${TARGET_PREP_MARKER} research first, then build.\n1. pdf exists`
    )
    expect(directive?.criteria).toEqual(['pdf exists'])
  })

  it('parses the lone control words', () => {
    expect(parseTargetDirective('/target pause')).toEqual({ target: '', criteria: [], control: 'pause' })
    expect(parseTargetDirective('/target RESUME')?.control).toBe('resume')
    expect(parseTargetDirective('/target clear')?.control).toBe('clear')
  })

  it('a control word inside a sentence is not a control', () => {
    const directive = parseTargetDirective('/target pause the deployment\n1. ship it')
    expect(directive?.control).toBeUndefined()
    expect(directive?.target).toBe('pause the deployment')
  })

  it('a bare /target re-reads the open record', () => {
    expect(parseTargetDirective('/target')).toEqual({ target: '', criteria: [] })
  })

  it('only a leading /target counts', () => {
    expect(parseTargetDirective('target something')).toBeNull()
    expect(parseTargetDirective('please /target this')).toBeNull()
  })
})

describe('the target record', () => {
  it('round-trips through the hidden transcript message', () => {
    const record = createTargetRecord('Ship it', ['tests pass'], OPENED)
    record.runs = [
      {
        id: 'run-1',
        role: 'research',
        instruction: 'find the docs',
        status: 'completed',
        startedAt: at(10),
        endedAt: at(20)
      }
    ]
    record.turns = 3
    const log = messages()
    upsertTargetState(log, record)
    expect(loadTargetRecord(log)).toEqual(record)
    expect(isTargetRecord(loadTargetRecord(log))).toBe(true)
  })

  it('keeps exactly one state message and rewrites it in place', () => {
    const log = messages()
    log.push(visible('do the thing'))
    const record = createTargetRecord('Ship it', [], OPENED)
    upsertTargetState(log, record)
    record.turns = 2
    upsertTargetState(log, record)
    expect(log.filter((message) => message.name === TARGET_STATE)).toHaveLength(1)
    expect(loadTargetRecord(log)?.turns).toBe(2)
  })

  it('ignores a corrupt state message instead of throwing', () => {
    const log: ChatMessage[] = [
      { id: 'm1', role: 'user', content: '{not json', createdAt: OPENED, hidden: true, name: TARGET_STATE }
    ]
    expect(loadTargetRecord(log)).toBeNull()
  })

  it('clears the record and hides the state row from the model history', () => {
    const log = messages()
    log.push(visible('do the thing'))
    upsertTargetState(log, createTargetRecord('Ship it', [], OPENED))
    const history = targetModelHistory(log)
    expect(history.some((message) => message.name === TARGET_STATE)).toBe(false)
    expect(removeTargetState(log)).toBe(true)
    expect(loadTargetRecord(log)).toBeNull()
    expect(removeTargetState(log)).toBe(false)
  })

  it('finds the newest human turn, or the continuation', () => {
    const log = messages()
    log.push(visible('first'))
    log.push({
      id: 'c1',
      role: 'user',
      content: 'continue',
      createdAt: OPENED,
      hidden: true,
      name: TARGET_CONTINUE
    })
    expect(findTargetUserIndex(log)).toBe(1)
    log.push({
      id: 'm2',
      role: 'user',
      content: 'manifest',
      createdAt: OPENED,
      hidden: true
    })
    expect(findTargetUserIndex(log)).toBe(1)
  })
})

describe('the stage ladder from real runs', () => {
  const record = () => createTargetRecord('Ship it', [], OPENED)

  it('starts at researching with no evidence', () => {
    expect(deriveTargetStage(record())).toBe('researching')
  })

  it('a running research run is researching', () => {
    expect(deriveTargetStage(record(), [run({ id: 'r1', status: 'running' })])).toBe('researching')
  })

  it('a completed research run while the task runs is building', () => {
    expect(
      deriveTargetStage(record(), [run({ id: 'r1', status: 'completed' })], true)
    ).toBe('building')
  })

  it('a settled task after research moves to verifying', () => {
    expect(
      deriveTargetStage(record(), [run({ id: 'r1', status: 'completed' })], false)
    ).toBe('verifying')
  })

  it('a running verify run is verifying', () => {
    expect(
      deriveTargetStage(
        record(),
        [run({ id: 'r1', status: 'completed' }), run({ id: 'r2', role: 'verify', status: 'running', startedAt: at(30) })],
        true
      )
    ).toBe('verifying')
  })

  it('a completed verify run is done once the turn settled, verifying while it runs', () => {
    const runs = [run({ id: 'r1', role: 'verify', status: 'completed' })]
    expect(deriveTargetStage(record(), runs, true)).toBe('verifying')
    expect(deriveTargetStage(record(), runs, false)).toBe('done')
  })

  it('a failed newest run is failed, an older failure superseded by a verify pass is not', () => {
    expect(deriveTargetStage(record(), [run({ id: 'r1', status: 'failed' })])).toBe('failed')
    expect(
      deriveTargetStage(record(), [
        run({ id: 'r1', status: 'failed' }),
        run({ id: 'r2', role: 'verify', status: 'completed', startedAt: at(30) })
      ])
    ).toBe('done')
  })

  it('only cancelled runs prove nothing and stay researching', () => {
    expect(deriveTargetStage(record(), [run({ id: 'r1', status: 'cancelled' })])).toBe('researching')
  })

  it('a recorded outcome wins over every run', () => {
    const failed = record()
    failed.outcome = { stage: 'failed', reason: 'cannot reach the API', at: at(60) }
    expect(deriveTargetStage(failed, [run({ id: 'r1', role: 'verify', status: 'completed' })])).toBe('failed')
  })

  it('attributes only runs that started inside this target', () => {
    const early = run({ id: 'old', status: 'completed', startedAt: '2026-12-19T09:00:00.000Z' })
    expect(targetRuns(record(), [early])).toEqual([])
    const held = record()
    held.runs = [
      { id: 'old', role: 'research', instruction: 'x', status: 'completed', startedAt: '2026-12-19T09:00:00.000Z' }
    ]
    expect(targetRuns(held, [early]).map((item) => item.id)).toEqual(['old'])
  })

  it('sync folds registry truth into the record, newest last', () => {
    const held = record()
    syncTargetRuns(held, [run({ id: 'r1', status: 'running' })])
    syncTargetRuns(held, [run({ id: 'r1', status: 'completed', endedAt: at(20) })])
    expect(held.runs).toHaveLength(1)
    expect(held.runs[0]?.status).toBe('completed')
  })
})

describe('observeTargetTurn', () => {
  it('counts the turn and takes a failed mark at its word', () => {
    const record = createTargetRecord('Ship it', [], OPENED)
    const outcome = observeTargetTurn(record, { text: 'TARGET_FAILED: the API is gone', toolCalls: 2 })
    expect(outcome?.stage).toBe('failed')
    expect(outcome?.reason).toBe('the API is gone')
    expect(record.turns).toBe(1)
  })

  it('refuses a done mark with no verify run behind it', () => {
    const record = createTargetRecord('Ship it', [], OPENED)
    expect(observeTargetTurn(record, { text: 'TARGET_DONE: trust me', toolCalls: 4 })).toBeNull()
    expect(record.outcome).toBeUndefined()
  })

  it('refuses a done mark in a turn that ran no tool', () => {
    const record = createTargetRecord('Ship it', [], OPENED)
    const verify = run({ id: 'r1', role: 'verify', status: 'completed' })
    expect(
      observeTargetTurn(record, { text: 'TARGET_DONE: verified', toolCalls: 0, runs: [verify] })
    ).toBeNull()
  })

  it('accepts a done mark after a verify run completed in a working turn', () => {
    const record = createTargetRecord('Ship it', [], OPENED)
    const verify = run({ id: 'r1', role: 'verify', status: 'completed' })
    const outcome = observeTargetTurn(record, {
      text: 'TARGET_DONE: tests pass and the verify report is clean',
      toolCalls: 3,
      runs: [verify]
    })
    expect(outcome?.stage).toBe('done')
    expect(record.outcome?.reason).toMatch(/verify report/)
  })
})

describe('openTarget and the controls', () => {
  it('opens a record from the directive and queues the opening brief', () => {
    const log = messages()
    const record = openTarget(log, { target: 'Ship it', criteria: ['tests pass'] })
    expect(record?.target).toBe('Ship it')
    expect(loadTargetRecord(log)?.target).toBe('Ship it')
    const opening = log[log.length - 1]!
    expect(opening.name).toBe(TARGET_CONTINUE)
    expect(opening.hidden).toBe(true)
    expect(opening.content).toContain('Target: Ship it')
    expect(opening.content).toContain('delegate_to_subagent')
    expect(opening.content).toContain('TARGET_DONE:')
  })

  it('a bare /target re-opens the stored record and clears its outcome', () => {
    const log = messages()
    const record = createTargetRecord('Ship it', [], OPENED)
    record.outcome = { stage: 'failed', reason: 'blocked', at: at(60) }
    upsertTargetState(log, record)
    const reopened = openTarget(log, { target: '', criteria: [] })
    expect(reopened?.target).toBe('Ship it')
    expect(reopened?.outcome).toBeUndefined()
  })

  it('pause, resume and clear act on the stored record', () => {
    const log = messages()
    upsertTargetState(log, createTargetRecord('Ship it', [], OPENED))

    expect(applyTargetControl(log, 'pause').ok).toBe(true)
    expect(loadTargetRecord(log)?.paused).toBe(true)

    expect(applyTargetControl(log, 'resume').ok).toBe(true)
    expect(loadTargetRecord(log)?.paused).toBe(false)

    const cleared = applyTargetControl(log, 'clear')
    expect(cleared.ok).toBe(true)
    expect(loadTargetRecord(log)).toBeNull()
  })

  it('refuses a control with no open target', () => {
    const result = applyTargetControl(messages(), 'pause')
    expect(result.ok).toBe(false)
    expect(result.reply).toMatch(/No target run is open/)
  })
})

describe('the brief', () => {
  it('states the target, the criteria, the real runs and the protocol', () => {
    const record = createTargetRecord('Ship the report', ['pdf exists'], OPENED)
    record.runs = [
      { id: 'r1', role: 'research', instruction: 'find the figures', status: 'completed', startedAt: at(10) }
    ]
    record.paused = true
    const brief = renderTargetBrief(record, true)
    expect(brief).toContain('Target: Ship the report')
    expect(brief).toContain('1. pdf exists')
    expect(brief).toContain('completed - research: find the figures')
    expect(brief).toContain('paused')
    expect(brief).toContain('TARGET_DONE')
  })

  it('the one-line protocol names the real tools and the honest close', () => {
    const protocol = renderTargetProtocol()
    expect(protocol).toContain(TARGET_PREP_MARKER)
    expect(protocol).toContain('web_search')
    expect(protocol).toContain('delegate_to_subagent')
    expect(protocol).toContain('TARGET_DONE')
    expect(protocol.includes('\n')).toBe(false)
  })
})
