/**
 * The hands-off controller: the long-horizon decisions the owner never sees.
 * What these prove: a run keeps going only while the goal is open, stops
 * honestly (complete only with every checkpoint met), never spins past the
 * stall budget, never outruns turns or wall clock, and classifies provider
 * trouble so a hiccup retries while a refusal ends the run in truth.
 */
import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@shared/types'
import { DEFAULT_HANDS_OFF_BUDGET } from '@shared/handsOff'
import {
  appendHandsOffContinuation,
  createHandsOffRecord,
  findHandsOffUserIndex,
  handsOffModelHistory,
  HandsOffRun,
  loadHandsOffRecord,
  parseCriteriaProposal,
  parseHandsOffDirective,
  parseMetMarks,
  renderHandsOffStopText,
  reopenHandsOffRecord,
  upsertHandsOffState
} from './handsOff'
import { isTransientProviderMessage } from '../backend/core/loop'

const EPOCH = '2026-01-01T00:00:00.000Z'

function run(
  objective = 'Clean the inbox',
  criteria = ['Archive all newsletters', 'Flag invoices'],
  budget = DEFAULT_HANDS_OFF_BUDGET,
  nowMs = Date.parse(EPOCH)
): HandsOffRun {
  const record = createHandsOffRecord(objective, criteria, budget, EPOCH)
  return new HandsOffRun(record, { now: () => nowMs })
}

function progressTurn(text = '', toolCalls = 1) {
  return { text, toolCalls, stepsAdded: toolCalls }
}

describe('continuation', () => {
  it('keeps going while a checkpoint is open, without asking the user', () => {
    const controller = run()
    expect(controller.observeTurn(progressTurn('Archived 40 newsletters', 5))).toBeNull()
    expect(controller.observeTurn({ text: 'HANDS_OFF_MET: 1', toolCalls: 2, stepsAdded: 2 })).toBeNull()
    expect(controller.turns).toBe(2)
    expect(controller.record.goal.met).toEqual([0])
  })

  it('counts a text-only turn with no verified checkpoint as no progress', () => {
    const controller = run()
    const outcome = controller.observeTurn({ text: 'I will get to it now.', toolCalls: 0, stepsAdded: 0 })
    expect(outcome).toBeNull()
    expect(controller.record.stalls).toBe(1)
    expect(controller.record.lastStallKind).toBe('no-progress')
  })
})

describe('honest completion', () => {
  it('says complete only when every checkpoint carries a met mark', () => {
    const controller = run()
    const outcome = controller.observeTurn({
      text: 'Inbox is clean. HANDS_OFF_MET: 1, 2',
      toolCalls: 4,
      stepsAdded: 4
    })
    expect(outcome).toMatchObject({ stop: 'complete', criteriaMet: 2, criteriaTotal: 2 })
  })

  it('refuses complete when the model merely declares victory', () => {
    const controller = run()
    const outcome = controller.observeTurn({
      text: 'All done — everything is finished.',
      toolCalls: 0,
      stepsAdded: 0
    })
    expect(outcome).toBeNull()
    expect(controller.record.goal.met).toEqual([])
  })

  it('prefers complete over the budget when both land on the same turn', () => {
    const controller = run('Ship it', ['Tests pass'], { maxTurns: 1, maxSeconds: 1800, maxStalls: 3 })
    const outcome = controller.observeTurn({ text: 'HANDS_OFF_MET: 1', toolCalls: 2, stepsAdded: 2 })
    expect(outcome?.stop).toBe('complete')
  })

  it('accepts a first-turn checkpoint proposal as progress', () => {
    const controller = run('Clean the inbox', [])
    const outcome = controller.observeTurn({
      text: 'HANDS_OFF_CRITERIA:\n1. zero unread\n2. no stray attachments',
      toolCalls: 0,
      stepsAdded: 0
    })
    expect(outcome).toBeNull()
    expect(controller.record.goal.criteria).toEqual(['zero unread', 'no stray attachments'])
    expect(controller.record.stalls).toBe(0)
  })
})

describe('stall detection', () => {
  it('ends the run when the same empty turn repeats past the stall budget', () => {
    const controller = run('Clean the inbox', ['Archive all newsletters'], {
      maxTurns: 60,
      maxSeconds: 1800,
      maxStalls: 2
    })
    expect(controller.observeTurn({ text: '', toolCalls: 0, stepsAdded: 0 })).toBeNull()
    const outcome = controller.observeTurn({ text: '', toolCalls: 0, stepsAdded: 0 })
    expect(outcome?.stop).toBe('stalled')
    expect(outcome?.reason).toMatch(/no text and no tool calls/i)
  })

  it('ends the run when the agent repeats the identical answer', () => {
    const controller = run('Clean the inbox', ['Archive all newsletters'], {
      maxTurns: 60,
      maxSeconds: 1800,
      maxStalls: 2
    })
    controller.observeTurn({ text: 'Stuck on permissions.', toolCalls: 0, stepsAdded: 0 })
    const outcome = controller.observeTurn({ text: 'Stuck on permissions.', toolCalls: 0, stepsAdded: 0 })
    expect(outcome?.stop).toBe('stalled')
    expect(outcome?.reason).toMatch(/kept answering/i)
  })

  it('resets the stall counter when work resumes', () => {
    const controller = run()
    controller.observeTurn({ text: '', toolCalls: 0, stepsAdded: 0 })
    controller.observeTurn({ text: '', toolCalls: 0, stepsAdded: 0 })
    expect(controller.record.stalls).toBe(2)
    controller.observeTurn(progressTurn('deleted 12 threads', 3))
    expect(controller.record.stalls).toBe(0)
    expect(controller.decide()).toBeNull()
  })

  it('turns a stalled run into blocked when the user refused the tools it needed', () => {
    const controller = run('Clean the inbox', ['Archive all newsletters'], {
      maxTurns: 60,
      maxSeconds: 1800,
      maxStalls: 1
    })
    controller.noteDenial('delete_path')
    const outcome = controller.observeTurn({ text: 'Cannot without deletion.', toolCalls: 0, stepsAdded: 0 })
    expect(outcome?.stop).toBe('blocked')
    expect(outcome?.reason).toMatch(/delete_path/)
  })

  it('gives one turn to route around a refusal, then ends blocked instead of stalled', () => {
    /* The distinction that matters: a run that is waiting on a person is not a
     * run that is idle, and it must not be reported as the latter. */
    const controller = run('Clean the inbox', ['Archive all newsletters'], {
      maxTurns: 60,
      maxSeconds: 1800,
      maxStalls: 5
    })
    controller.noteDenial('delete_path')
    expect(controller.observeTurn(progressTurn('Deleted nothing, but tidied the rest.', 3))).toBeNull()
    const outcome = controller.observeTurn({ text: 'Nothing else I can do.', toolCalls: 0, stepsAdded: 0 })
    expect(outcome?.stop).toBe('blocked')
    expect(outcome?.reason).toMatch(/delete_path/)
  })

  it('ends on the second refusal without waiting for the stall budget', () => {
    const controller = run('Clean the inbox', ['Archive all newsletters'], {
      maxTurns: 60,
      maxSeconds: 1800,
      maxStalls: 5
    })
    controller.noteDenial('delete_path')
    expect(controller.observeTurn(progressTurn('tidied the rest', 3))).toBeNull()
    controller.noteDenial('send_email')
    const outcome = controller.observeTurn(progressTurn('sent nothing either', 2))
    expect(outcome?.stop).toBe('blocked')
    expect(outcome?.reason).toMatch(/send_email/)
  })

  it('still completes when the refusal was routed around and the work closed', () => {
    const controller = run('Clean the inbox', ['Archive all newsletters'])
    controller.noteDenial('delete_path')
    const outcome = controller.observeTurn({ text: 'Archived instead. HANDS_OFF_MET: 1', toolCalls: 4, stepsAdded: 4 })
    expect(outcome?.stop).toBe('complete')
  })
})

describe('budget enforcement', () => {
  it('ends with budget when the turn ceiling lands', () => {
    const controller = run('Ship it', ['Tests pass'], { maxTurns: 2, maxSeconds: 1800, maxStalls: 5 })
    expect(controller.observeTurn(progressTurn('one', 2))).toBeNull()
    const outcome = controller.observeTurn(progressTurn('two', 2))
    expect(outcome?.stop).toBe('budget')
    expect(outcome?.reason).toMatch(/all 2 hands-off turns/)
  })

  it('ends with budget when the wall clock lands', () => {
    const record = createHandsOffRecord('Ship it', ['Tests pass'], DEFAULT_HANDS_OFF_BUDGET, EPOCH)
    const controller = new HandsOffRun(record, {
      now: () => Date.parse(EPOCH) + (DEFAULT_HANDS_OFF_BUDGET.maxSeconds + 1) * 1000
    })
    const outcome = controller.observeTurn(progressTurn('slow but working', 2))
    expect(outcome?.stop).toBe('budget')
    expect(outcome?.reason).toMatch(/wall-clock limit/)
  })
})

describe('transient provider failures', () => {
  it('recognizes the shapes worth retrying', () => {
    for (const message of [
      'HTTP 429 Too Many Requests: rate limit reached',
      'fetch failed: connection reset by peer',
      'socket hang up',
      '502 Bad Gateway',
      'provider is overloaded, try again',
      'ETIMEDOUT while talking to api',
      '402 quota exceeded'
    ]) {
      expect(isTransientProviderMessage(message)).toBe(true)
    }
  })

  it('never retries a refusal on grounds', () => {
    for (const message of [
      '401 The API key is invalid',
      '403 this key may not use that model',
      'Invalid arguments for write_file: path: required'
    ]) {
      expect(isTransientProviderMessage(message)).toBe(false)
    }
  })

  it('blocks the run immediately when the provider refuses on grounds', () => {
    const controller = run()
    const outcome = controller.observeFailure(new Error('401 The API key is invalid'))
    expect(outcome?.stop).toBe('blocked')
    expect(outcome?.reason).toMatch(/will not pass on retry/i)
  })

  it('counts the identical transient failure until it stalls', () => {
    const controller = run('Ship it', ['Tests pass'], { maxTurns: 60, maxSeconds: 1800, maxStalls: 2 })
    expect(controller.observeFailure(new Error('429 rate limit'))).toBeNull()
    const outcome = controller.observeFailure(new Error('429 rate limit'))
    expect(outcome?.stop).toBe('stalled')
    expect(outcome?.reason).toMatch(/same provider failure repeated/i)
  })

  it('gives a different transient failure a fresh stall count', () => {
    const controller = run('Ship it', ['Tests pass'], { maxTurns: 60, maxSeconds: 1800, maxStalls: 2 })
    controller.observeFailure(new Error('429 rate limit'))
    expect(controller.observeFailure(new Error('connection reset by peer'))).toBeNull()
    expect(controller.record.stalls).toBe(1)
  })
})

describe('protocol parsing', () => {
  it('reads the /hands-off command into objective and checkpoints', () => {
    const directive = parseHandsOffDirective(
      '/hands-off Clean my inbox\n1. archive every newsletter\n2) flag all invoices\n- nothing left unread'
    )
    expect(directive).toEqual({
      objective: 'Clean my inbox',
      criteria: ['archive every newsletter', 'flag all invoices', 'nothing left unread']
    })
  })

  it('accepts a bare command and ignores ordinary messages', () => {
    expect(parseHandsOffDirective('/hands-off')).toEqual({ objective: '', criteria: [] })
    expect(parseHandsOffDirective('just clean my inbox')).toBeNull()
  })

  it('drops the composer prep-protocol line from criteria', () => {
    const directive = parseHandsOffDirective(
      '/hands-off Build the dashboard\nHands-off prep protocol: research first (web_search), load skills (read_skill), read code, then build and verify.\n1. Charts render'
    )
    expect(directive).toEqual({ objective: 'Build the dashboard', criteria: ['Charts render'] })
  })

  it('parses pause/resume/clear control words', () => {
    expect(parseHandsOffDirective('/hands-off pause')).toEqual({
      objective: '',
      criteria: [],
      control: 'pause'
    })
    expect(parseHandsOffDirective('/hands-off RESUME')?.control).toBe('resume')
    expect(parseHandsOffDirective('/hands-off clear')?.control).toBe('clear')
    /* a real objective that merely starts with a control-like word is untouched */
    expect(parseHandsOffDirective('/hands-off pause the deployment\n1. ship it')?.control).toBeUndefined()
  })

  it('reads met marks case-insensitively and drops out-of-range numbers', () => {
    const text = 'hands_off_met: 1, 3\nHANDS_OFF_MET: 2 and 9'
    expect(parseMetMarks(text, 3)).toEqual([0, 1, 2])
  })

  it('reads a proposed checkpoint list, capped and cleaned', () => {
    expect(parseCriteriaProposal('HANDS_OFF_CRITERIA:\n1. tests pass\n2. deploy live')).toEqual([
      'tests pass',
      'deploy live'
    ])
    expect(parseCriteriaProposal('nothing here')).toEqual([])
  })
})

describe('the record rides in the task transcript', () => {
  function user(content: string, hidden = false, name?: string): ChatMessage {
    return { id: `m-${content.slice(0, 6)}`, role: 'user', content, createdAt: EPOCH, hidden, name }
  }

  it('inserts the state before the last visible user message so history carries it', () => {
    const messages = [user('attachment manifest', true), user('/hands-off Clean the inbox')]
    upsertHandsOffState(messages, createHandsOffRecord('Clean the inbox', ['a'], DEFAULT_HANDS_OFF_BUDGET, EPOCH))
    expect(messages.map((message) => message.name)).toEqual([undefined, 'hands_off_state', undefined])
    expect(messages[2].content).toBe('/hands-off Clean the inbox')
  })

  it('rewrites the state in place instead of stacking copies', () => {
    const messages: ChatMessage[] = []
    const record = createHandsOffRecord('Goal', ['a'], DEFAULT_HANDS_OFF_BUDGET, EPOCH)
    upsertHandsOffState(messages, record)
    record.turns = 7
    upsertHandsOffState(messages, record)
    expect(messages.filter((message) => message.name === 'hands_off_state')).toHaveLength(1)
    expect(loadHandsOffRecord(messages)?.turns).toBe(7)
  })

  it('survives garbage in the state slot', () => {
    const messages: ChatMessage[] = [user('{not json', true, 'hands_off_state')]
    expect(loadHandsOffRecord(messages)).toBeNull()
  })

  it('anchors the next model call on the continuation, never on manifests or state', () => {
    const messages = [
      user('the owner asks', false),
      user('{"state":1}', true, 'hands_off_state'),
      user('continuation', true, 'hands_off_continue')
    ]
    expect(findHandsOffUserIndex(messages)).toBe(2)
    messages.pop()
    expect(findHandsOffUserIndex(messages)).toBe(0)
  })

  it('appends the continuation with the open checkpoints and the protocol', () => {
    const messages: ChatMessage[] = []
    const controller = run()
    controller.observeTurn({ text: 'HANDS_OFF_MET: 1', toolCalls: 2, stepsAdded: 2 })
    appendHandsOffContinuation(messages, controller.record)
    const content = messages[0].content
    expect(messages[0].hidden).toBe(true)
    expect(content).toContain('[x] 1. Archive all newsletters')
    expect(content).toContain('[ ] 2. Flag invoices')
    expect(content).toContain('HANDS_OFF_MET:')
  })

  it('writes the opening brief when the run has not answered yet', () => {
    const messages: ChatMessage[] = []
    const controller = run()
    appendHandsOffContinuation(messages, controller.record, true)
    const content = messages[0].content
    expect(content).toContain('This task runs hands-off')
    expect(content).not.toContain('The previous turn')
    expect(content).toContain('Objective: Clean the inbox')
  })

  it('keeps the ledger JSON out of the transcript the model is sent', () => {
    const messages: ChatMessage[] = [user('the owner asks', false)]
    const record = createHandsOffRecord('Clean the inbox', ['a'], DEFAULT_HANDS_OFF_BUDGET, EPOCH)
    upsertHandsOffState(messages, record)
    messages.push(user('a manifest', true), user('continuation', true, 'hands_off_continue'))
    const sent = handsOffModelHistory(messages)
    expect(sent.some((message) => message.name === 'hands_off_state')).toBe(false)
    /* Everything the reader and the next turn need stays where it was. */
    expect(sent.map((message) => message.content)).toEqual([
      'the owner asks',
      'a manifest',
      'continuation'
    ])
  })
})

describe('re-opening a stopped goal', () => {
  it('clears the honest outcome and the stall ledger when the user sends again', () => {
    const controller = run('Ship it', ['Tests pass'], { maxTurns: 1, maxSeconds: 1800, maxStalls: 3 })
    controller.observeTurn(progressTurn('', 0))
    const record = controller.record
    expect(record.outcome?.stop).toBe('budget')
    reopenHandsOffRecord(record, '2026-05-05T00:00:00.000Z')
    expect(record.outcome).toBeUndefined()
    expect(record.stalls).toBe(0)
    expect(record.goal.startedAt).toBe('2026-05-05T00:00:00.000Z')
    expect(record.turns).toBe(1)
  })
})

describe('the stop line the UI reads', () => {
  it('names the stop kind, the reason, and the counts', () => {
    const controller = run('Ship it', ['Tests pass'], { maxTurns: 1, maxSeconds: 1800, maxStalls: 5 })
    const outcome = controller.observeTurn(progressTurn('', 0))!
    expect(renderHandsOffStopText(outcome)).toMatch(
      /^hands-off budget: .* \(0\/1 checkpoints, 1 turns\)$/
    )
  })
})
