/**
 * The person's hand on an open hands-off goal: what an amendment may write, and
 * the one thing it may never write. A checkpoint closing stays the model's own
 * verified evidence (`HANDS_OFF_MET:` behind a real tool run), so these tests
 * hold the line from the other side — the amend path cannot tick anything, and
 * refuses when there is no goal open.
 */
import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@shared/types'
import type { HandsOffAmendment } from '@shared/handsOff'
import { DEFAULT_HANDS_OFF_BUDGET } from '@shared/handsOff'
import {
  HandsOffRun,
  amendHandsOffCheckpoints,
  createHandsOffRecord,
  loadHandsOffRecord,
  upsertHandsOffState
} from './handsOff'

const EPOCH = '2026-01-01T09:00:00.000Z'

function transcript(criteria: string[], met: number[] = []): ChatMessage[] {
  const messages: ChatMessage[] = [
    { id: 'msg-owner', role: 'user', content: 'Clean the inbox', createdAt: EPOCH }
  ]
  const record = createHandsOffRecord('Clean the inbox', criteria, DEFAULT_HANDS_OFF_BUDGET, EPOCH)
  record.goal.met = met
  upsertHandsOffState(messages, record)
  return messages
}

const goal = (messages: ChatMessage[]) => loadHandsOffRecord(messages)?.goal

function amend(messages: ChatMessage[], amendment: HandsOffAmendment) {
  return amendHandsOffCheckpoints(messages, amendment)
}

describe('amending the checkpoint list', () => {
  it('appends a checkpoint and writes it into the same hidden state message', () => {
    const messages = transcript(['Archive newsletters'])

    const result = amend(messages, { op: 'add', text: '  Flag invoices  ' })

    expect(result.ok).toBe(true)
    expect(goal(messages)?.criteria).toEqual(['Archive newsletters', 'Flag invoices'])
    const state = messages.find((message) => message.name === 'hands_off_state')
    expect(state?.hidden).toBe(true)
    expect(JSON.parse(state?.content ?? '{}').goal.criteria).toEqual([
      'Archive newsletters',
      'Flag invoices'
    ])
  })

  it('rewords a checkpoint in place without disturbing the ticks', () => {
    const messages = transcript(['Archive newsletters', 'Flag invoices'], [0])

    amend(messages, { op: 'edit', index: 1, text: 'Flag every invoice' })

    expect(goal(messages)?.criteria).toEqual(['Archive newsletters', 'Flag every invoice'])
    expect(goal(messages)?.met).toEqual([0])
  })

  it('refuses to reword a checkpoint into nothing', () => {
    const messages = transcript(['Archive newsletters'])

    expect(amend(messages, { op: 'edit', index: 0, text: '   ' })).toEqual({
      ok: false,
      refusal: 'bad-edit'
    })
    expect(goal(messages)?.criteria).toEqual(['Archive newsletters'])
  })

  it('drops a checkpoint and moves the ticks that followed it', () => {
    const messages = transcript(['One', 'Two', 'Three'], [1])

    amend(messages, { op: 'remove', index: 0 })

    expect(goal(messages)?.criteria).toEqual(['Two', 'Three'])
    /* The proved checkpoint is still the proved one, at its new position. */
    expect(goal(messages)?.met).toEqual([0])
  })

  it('takes the tick with the checkpoint when a met row is removed', () => {
    const messages = transcript(['One', 'Two'], [0])

    amend(messages, { op: 'remove', index: 0 })

    expect(goal(messages)?.criteria).toEqual(['Two'])
    expect(goal(messages)?.met).toEqual([])
  })

  it('refuses an index that is no longer in the list', () => {
    const messages = transcript(['One'])

    expect(amend(messages, { op: 'edit', index: 4, text: 'Late' })).toEqual({
      ok: false,
      refusal: 'bad-edit'
    })
    expect(messages.filter((message) => message.name === 'hands_off_state')).toHaveLength(1)
  })
})

describe('what an amendment may not do', () => {
  it('cannot mark a checkpoint met, whatever the payload carries', () => {
    const messages = transcript(['One', 'Two'])
    /* Exactly what the bridge could hand over if a caller tried: the shape is
     * checked, and only `criteria` is ever read. */
    const smuggled = { op: 'add', text: 'Three', met: [0, 1] } as unknown as HandsOffAmendment

    amend(messages, smuggled)

    expect(goal(messages)?.met).toEqual([])
    expect(loadHandsOffRecord(messages)?.outcome).toBeUndefined()
  })

  it('will not close a goal by adding a checkpoint that reads as already ticked', () => {
    const messages = transcript(['One'], [0])

    amend(messages, { op: 'add', text: 'Two' })

    const record = loadHandsOffRecord(messages)
    if (!record) throw new Error('the ledger should be readable')
    expect(record.goal.met).toEqual([0])
    expect(record.goal.criteria).toEqual(['One', 'Two'])
    /* The wall clock is pinned: an epoch-stamped fixture must not end on budget. */
    const settled = new HandsOffRun(record, { now: () => Date.parse(EPOCH) }).decide()
    expect(settled).toBeNull()
  })

  it('refuses when there is no hands-off goal at all', () => {
    const messages: ChatMessage[] = [
      { id: 'msg-owner', role: 'user', content: 'Just a chat', createdAt: EPOCH }
    ]

    expect(amend(messages, { op: 'add', text: 'One' })).toEqual({
      ok: false,
      refusal: 'no-goal'
    })
    expect(messages).toHaveLength(1)
  })

  it('refuses a goal that already ended honestly', () => {
    const messages = transcript(['One'])
    const record = loadHandsOffRecord(messages)
    if (!record) throw new Error('the ledger should be readable')
    record.outcome = {
      stop: 'stalled',
      reason: 'no progress',
      at: EPOCH,
      turns: 3,
      criteriaMet: 0,
      criteriaTotal: 1
    }
    upsertHandsOffState(messages, record)

    expect(amend(messages, { op: 'add', text: 'Two' })).toEqual({
      ok: false,
      refusal: 'no-goal'
    })
    expect(goal(messages)?.criteria).toEqual(['One'])
  })
})

describe('an amendment reaching the run that is already going', () => {
  it('the live controller works the amended list, not the one it started on', () => {
    const messages = transcript(['Archive newsletters', 'Flag invoices'])
    const record = loadHandsOffRecord(messages)
    if (!record) throw new Error('the ledger should be readable')
    const controller = new HandsOffRun(record)

    amend(messages, { op: 'add', text: 'Empty the trash' })

    expect(controller.goal.criteria).toHaveLength(3)
    expect(controller.openCriteria()).toContain('Empty the trash')
    /* The controller writes its own record back every turn; an amendment that
     * only reached the transcript would be erased by the next one. */
    upsertHandsOffState(messages, controller.record)
    const state = messages.find((message) => message.name === 'hands_off_state')
    const written = JSON.parse(state?.content ?? '{}') as { goal: { criteria: string[] } }
    expect(written.goal.criteria).toEqual(['Archive newsletters', 'Flag invoices', 'Empty the trash'])
  })

  it('a met mark survives the turn that follows an amendment', () => {
    const messages = transcript(['Archive newsletters', 'Flag invoices'])
    const record = loadHandsOffRecord(messages)
    if (!record) throw new Error('the ledger should be readable')
    const controller = new HandsOffRun(record, { now: () => Date.parse(EPOCH) })
    controller.observeTurn({ text: 'HANDS_OFF_MET: 1', toolCalls: 2, stepsAdded: 1 })

    amend(messages, { op: 'add', text: 'Empty the trash' })

    expect(controller.record.goal.met).toEqual([0])
    expect(controller.record.goal.criteria).toHaveLength(3)
    expect(controller.allMet()).toBe(false)
  })
})
