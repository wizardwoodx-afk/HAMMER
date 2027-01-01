import { describe, expect, it } from 'vitest'
import { askedDeed, claimsIn, nudgeFor, OutcomeRecord, reachOf, sendableOf, type SentBook } from './outcome'

const book = (): SentBook => {
  const sent = new Map<string, number>()
  return { last: (key) => sent.get(key) ?? null, add: (key, at) => void sent.set(key, at) }
}
const HOUR = 3_600_000
const mail = { action: 'GMAIL_SEND_EMAIL', arguments: { recipient_email: 'ravi@example.com', subject: 'Invoice 41', body: 'Please find it attached.' } }
const invoice = { action: 'GMAIL_SEND_EMAIL', arguments: { to: 'ravi@example.com', invoice_number: 'INV-41', body: 'x' } }

describe('what an answer claims', () => {
  it('reads things said to be done', () => {
    expect(claimsIn('I sent the email to Ravi.').map((c) => c.deed)).toEqual(['sent'])
    expect(claimsIn('The table has been booked for 8 pm.').map((c) => c.deed)).toEqual(['booked'])
    expect(claimsIn('Done. All tests pass.').map((c) => c.deed)).toEqual(['tested'])
    expect(claimsIn('The email has been sent, so you can relax.').map((c) => c.deed)).toEqual(['sent'])
  })
  it('leaves plans, offers, refusals, quotes and history alone', () => {
    for (const line of [
      'I will send it tomorrow.',
      'I have not sent anything.',
      'Once you approve, the email is sent.',
      'Should I have it sent?',
      'I drafted a reply for you.',
      'Nintendo was created in 1889.',
      'Published in 1990, it sold well.',
      'You sent that yesterday.',
      'Use `git commit` and it is saved.',
      'Hey there! How can I help you today?'
    ]) expect(claimsIn(line), line).toEqual([])
  })
})

describe('what was asked', () => {
  it('knows a request from a question or a draft', () => {
    expect(askedDeed('Please send Ravi the invoice')).toBe('sent')
    expect(askedDeed('can you book a table for two')).toBe('booked')
    expect(askedDeed('How do I send an invoice?')).toBeNull()
    expect(askedDeed('Email draft for Ravi, do not send it')).toBeNull()
  })
})

describe('how far a call reaches', () => {
  it('tells looking, changing here and reaching others apart', () => {
    expect(reachOf('read_file', {})).toBe('read')
    expect(reachOf('write_file', {})).toBe('here')
    expect(reachOf('apps_run', { action: 'GMAIL_FETCH_EMAILS' })).toBe('read')
    expect(reachOf('apps_run', mail)).toBe('out')
    expect(reachOf('apps_find', { task: 'send an email' })).toBe('read')
    expect(reachOf('apps_read', { action: 'GMAIL_FETCH_EMAILS' })).toBe('read')
    expect(reachOf('some_new_tool', {})).toBe('out')
  })
  it('gives the same message one identity, however it is spaced', () => {
    const other = { ...mail, arguments: { ...mail.arguments, subject: '  invoice  41 ' } }
    expect(sendableOf('x', mail)?.key).toBe(sendableOf('x', other)?.key)
    expect(sendableOf('x', { ...mail, arguments: { ...mail.arguments, recipient_email: 'b@example.com' } })?.key).not.toBe(sendableOf('x', mail)?.key)
    expect(sendableOf('x', { action: 'POST_NOTE', text: 'hi' })).toBeNull()
  })
})

describe('sending twice', () => {
  it('holds a repeat until the person has been asked', () => {
    const sent = book()
    let at = 1_000 * HOUR
    const turn = (asked = 'send it') => new OutcomeRecord({ engineId: 'personal', asked, book: sent, now: () => at })
    const first = turn()
    expect(first.before('apps_run', mail)).toBeNull()
    first.after('apps_run', mail, { ok: true, output: 'ok' })
    at += 2 * HOUR
    const second = turn()
    expect(second.before('apps_run', mail)).toContain('2 hours ago')
    expect(second.before('apps_run', mail)).not.toBeNull()
    second.after('ask_user', {}, { ok: true, output: 'yes' })
    expect(second.before('apps_run', mail)).toBeNull()
    expect(turn('please resend it').before('apps_run', mail)).toBeNull()
    at += 20 * HOUR
    expect(turn().before('apps_run', mail)).toBeNull()
  })
  it('looks back much further for an invoice at work than for a message at home', () => {
    for (const [engineId, held] of [['personal', false], ['work', true]] as const) {
      const sent = book()
      new OutcomeRecord({ engineId, asked: 'x', book: sent, now: () => 0 }).after('apps_run', invoice, { ok: true })
      const later = new OutcomeRecord({ engineId, asked: 'x', book: sent, now: () => 20 * 24 * HOUR })
      expect(later.before('apps_run', invoice) !== null).toBe(held)
    }
  })
})

describe('a call that ended without an answer', () => {
  it('must be looked up before it is tried again', () => {
    const turn = new OutcomeRecord({ engineId: 'work', asked: 'send it' })
    turn.after('apps_run', mail, { ok: false, error: 'Request timed out' })
    expect(turn.before('apps_run', mail)).toContain('may have gone through')
    expect(turn.check('It timed out.').unanswered).toBe(1)
    turn.after('apps_run', { action: 'GMAIL_FETCH_EMAILS' }, { ok: true, output: '[]' })
    expect(turn.before('apps_run', mail)).toBeNull()
  })
  it('lets a plain refusal be corrected and tried again', () => {
    const turn = new OutcomeRecord({ engineId: 'work', asked: 'send it' })
    turn.after('apps_run', mail, { ok: false, error: 'Invalid address' })
    expect(turn.before('apps_run', mail)).toBeNull()
  })
})

describe('the finished answer', () => {
  it('names a claim nothing backs, and is quiet when something does', () => {
    const turn = new OutcomeRecord({ engineId: 'personal', asked: 'send Ravi the note' })
    turn.after('read_file', {}, { ok: true, output: 'note' })
    expect(nudgeFor(turn.check('I sent the note to Ravi.'))).toContain('I sent the note to Ravi.')
    turn.after('apps_run', mail, { ok: true, output: 'ok' })
    const check = turn.check('I sent the note to Ravi.')
    expect(nudgeFor(check)).toBeNull()
    expect(check).toMatchObject({ looked: 1, sent: 1, unbacked: [] })
  })
  it('notices a request that was quietly not done', () => {
    const turn = new OutcomeRecord({ engineId: 'personal', asked: 'Send Ravi the note' })
    expect(turn.check('Here is the note, nicely worded.').undone).toBe('sent')
    expect(turn.check('I cannot reach your mail, connect it first.').undone).toBeUndefined()
    expect(turn.check('Which Ravi do you mean?').undone).toBeUndefined()
  })
  it('traces amounts at work and leaves them alone at home', () => {
    const answer = 'Ravi owes ₹12,500 and Meena owes ₹900.'
    const seen = { ok: true, output: { customer: 'Ravi', due: 12500 } }
    const work = new OutcomeRecord({ engineId: 'work', asked: 'Who owes me money?' })
    work.after('desk_read', {}, seen)
    expect(work.check(answer).untraced).toEqual(['900'])
    const home = new OutcomeRecord({ engineId: 'personal', asked: 'Who owes me money?' })
    home.after('desk_read', {}, seen)
    expect(home.check(answer).untraced).toBeUndefined()
  })
  it('says what finished means only when there is work, and differently per space', () => {
    const line = (engineId: 'personal' | 'work', asked: string) => new OutcomeRecord({ engineId, asked }).finishLine()
    expect(line('personal', 'hello there')).toBeNull()
    expect(line('personal', 'Book a table for tonight')).not.toBe(line('work', 'Book a table for tonight'))
  })
})
