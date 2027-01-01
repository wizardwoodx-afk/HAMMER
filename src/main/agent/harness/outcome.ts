/**
 * What a turn really did, held against what it says it did.
 *
 * The rest of the harness decides whether a call may run. This part watches
 * what came back and answers four questions with facts instead of a second
 * opinion from the same model:
 *
 *   1. Was the thing that was asked for done at all?
 *   2. Does the answer claim something no tool result backs?
 *   3. Is this message, order or payment about to go out twice?
 *   4. Did a call end without telling us whether it went through?
 *
 * Both spaces ask the same four, by different rules. A person at home minds a
 * message sent twice in an evening; a business minds an invoice sent twice in
 * a quarter, and minds an amount nobody can trace.
 *
 * Grounded in: deterministic tool gates fed only by tool results and the
 * person's own words (NOMOS, arXiv 2610.11030); record lookup before repeating
 * a write whose outcome is unknown (SafeRetry 2612.22975, LIMBO 2609.29095);
 * feedback naming the exact unmet point rather than a generic "check again"
 * (PolicyGuard 2606.29225).
 */
import { createHash } from 'node:crypto'
import type { EngineId } from '@shared/engines'
import type { AnswerCheck } from '@shared/types'
import { actionClassOf } from '../../engines/toolPacks'

/* ------------------------------------------------------- the two spaces --- */

export interface SpaceRules {
  /** the same message to the same person inside this window is a repeat */
  messageHours: number
  /** the same invoice, order or payment inside this window is a repeat */
  moneyHours: number
  /** every amount in the answer must be traceable to a source */
  traceAmounts: boolean
  /** what "finished" means, told to the model before it starts */
  finish: string
}

const DAY = 24

export const SPACE_RULES: Readonly<Record<'personal' | 'work', SpaceRules>> = {
  personal: {
    messageHours: 12,
    moneyHours: 7 * DAY,
    traceAmounts: false,
    finish:
      'Finished means the thing itself exists or has gone out, not that it was described. ' +
      'Nothing reaches another person, and nothing is bought, booked or cancelled, until the person has seen exactly what and to whom. ' +
      'Close with what is done and the one thing left for them, if there is one.'
  },
  work: {
    messageHours: 3 * DAY,
    moneyHours: 45 * DAY,
    traceAmounts: true,
    finish:
      'Finished means someone else in the business could pick it up: who it concerns, the reference, the amount, the date, and where the file is. ' +
      'Copy amounts, names and references from the record they came from, never from memory; if you worked a figure out, say from what. ' +
      'When a customer, order, quote or invoice changed, keep the desk record in step.'
  }
}

const rulesFor = (engineId: EngineId): SpaceRules =>
  engineId === 'personal' ? SPACE_RULES.personal : SPACE_RULES.work

/* -------------------------------------------------- what a call amounts to */

/** read: changes nothing. here: changes this computer. out: reaches others. */
export type Reach = 'read' | 'here' | 'out'

const READS = /(^|_)(get|list|fetch|search|find|read|query|lookup|retrieve|view|count|describe|schemas?|info|status)(_|$)/i
const WRITES =
  /(^|_)(send|post|create|add|update|delete|remove|reply|forward|pay|charge|refund|book|cancel|publish|insert|upsert|patch|submit|approve|invite|share|move|archive)(_|$)/i

/** The action a connector call really carries: its own name says "run". */
function innerAction(tool: string, args: Record<string, unknown>): string {
  for (const key of ['action', 'toolSlug', 'tool_slug', 'tool', 'method', 'operation', 'name']) {
    const value = args[key]
    if (typeof value === 'string' && /^[\w.:-]{3,120}$/.test(value)) return `${tool}_${value}`
  }
  return tool
}

export function reachOf(tool: string, args: Record<string, unknown>): Reach {
  const kind = actionClassOf(tool)
  if (kind === 'read') return 'read'
  if (kind === 'local_reversible') return 'here'
  if (/^(run_command|run_checks|studio_|delete_path|teammate|delegate_)/.test(tool)) return 'here'
  const name = innerAction(tool, args).replace(/([a-z])([A-Z])/g, '$1_$2')
  if (WRITES.test(name)) return 'out'
  if (READS.test(name)) return 'read'
  return 'out'
}

type Flat = Array<[key: string, value: string]>

/** Every plain value in the arguments with the key it sat under. */
function flatten(value: unknown, key = '', into: Flat = [], depth = 0): Flat {
  if (into.length > 200 || depth > 6 || value === null || value === undefined) return into
  if (typeof value === 'object') {
    for (const [inner, item] of Object.entries(value)) {
      flatten(item, Array.isArray(value) ? key : inner, into, depth + 1)
    }
  } else into.push([key.toLowerCase(), String(value).trim()])
  return into
}

const WHO = /^(to|cc|recipients?(_email)?|emails?|phone(_number)?|chat_?id|channel(_id)?|attendees?|customer(_id)?|payee|user_?id|handle|contact)$/
const REFERENCE = /(^|_)(invoice|order|quote|booking|payment|reference|ref|po)(_?(id|no|number|ref))?$/
const AMOUNT = /^(amount|total|price|value|sum)(_|$)/
const WORDS = /^(subject|title|summary|body|text|message|content|html_?body)$/

export interface Sendable {
  /** what makes two sends the same one; never the text itself */
  key: string
  money: boolean
  /** who or what it concerns, for the sentence the person reads */
  about: string
}

const tidy = (value: string): string => value.toLowerCase().replace(/\s+/g, ' ').trim()

/** The identity of an outgoing message, order or payment. Null when the call
 *  does not say who or what it is for: then there is nothing to compare. */
export function sendableOf(tool: string, args: Record<string, unknown>): Sendable | null {
  const flat = flatten(args)
  const who = [...new Set(flat.filter(([key]) => WHO.test(key)).map(([, value]) => tidy(value)))].sort()
  const reference = flat.filter(([key]) => REFERENCE.test(key)).map(([, value]) => tidy(value)).sort()
  const amount = flat.filter(([key]) => AMOUNT.test(key)).map(([, value]) => value.replace(/[^\d.]/g, '')).filter(Boolean)
  const words = flat.filter(([key]) => WORDS.test(key)).map(([, value]) => tidy(value)).join(' ').slice(0, 400)
  if (who.length === 0 && reference.length === 0) return null
  const what = reference.length > 0 ? reference.join('|') : amount.length > 0 ? `${amount.join('|')} ${words}` : words
  if (!what) return null
  const action = innerAction(tool, args).toLowerCase()
  const money = amount.length > 0 || /(pay|charge|refund|invoice|order|purchase|transfer)/.test(`${action} ${reference.length > 0 ? 'invoice' : ''}`)
  return {
    key: createHash('sha256').update([action, who.join(','), what].join('\u0000')).digest('hex'),
    money,
    about: (reference[0] ?? who[0] ?? '').slice(0, 80)
  }
}

/** What went out before, across every chat. Only fingerprints are kept. */
export interface SentBook {
  last(key: string): number | null
  add(key: string, at: number): void
}

/* ---------------------------------------------------- reading the answer --- */

type Deed = 'sent' | 'paid' | 'booked' | 'posted' | 'deleted' | 'made' | 'tested'

const DEEDS: ReadonlyArray<{ deed: Deed; said: RegExp; asked: RegExp | null }> = [
  { deed: 'sent', said: /\b(sent|emailed|messaged|replied|forwarded|notified)\b/i, asked: /\b(send|email|message|reply|forward|notify|text)\b/i },
  { deed: 'paid', said: /\b(paid|purchased|bought|refunded|transferred|ordered)\b/i, asked: /\b(pay|buy|purchase|refund|transfer|order)\b/i },
  { deed: 'booked', said: /\b(booked|reserved|scheduled|rescheduled|cancelled|canceled)\b/i, asked: /\b(book|reserve|schedule|reschedule|cancel)\b/i },
  { deed: 'posted', said: /\b(posted|published|shared|submitted|uploaded)\b/i, asked: /\b(post|publish|submit|upload)\b/i },
  { deed: 'deleted', said: /\b(deleted|removed|erased)\b/i, asked: /\b(delete|remove|erase)\b/i },
  { deed: 'made', said: /\b(created|saved|wrote|written|updated|edited|added|fixed|renamed|moved|generated)\b/i, asked: null },
  { deed: 'tested', said: /\b(tests? (now )?(pass(es|ed)?|succeed(s|ed)?)|(built|compiled) (cleanly|successfully)|ran the tests)\b/i, asked: null }
]

/** The agent speaking of its own work: "I sent", "has been sent", "Sent the…".
 *  Plain "was sent" is left out: that is how anyone describes the world. */
const DONE_VOICE =
  /(\bI(?:'ve| have)?\b|\bwe(?:'ve| have)?\b|\b(?:has|have) (?:now |just )?been\b|\b(?:is|are) now\b|\bsuccessfully\b|^\W*(?:done\W+)?(?:sent|emailed|paid|booked|scheduled|posted|published|deleted|removed|created|saved|updated|added|fixed)\b(?! (?:in|by|on|from|between)\b))/i
/** Not a claim: refused, planned, offered, or already in the past. */
const NOT_CLAIMED =
  /\b(not|never|no|cannot|can't|couldn't|didn't|haven't|hasn't|wasn't|won't|isn't|unable|failed|will|would|could|can|should|may|might|ready to|going to|about to|want me to|shall|draft|drafted|yesterday|earlier|previously|last (week|month|time)|already)\b/i
/** A condition covers the whole sentence, wherever it stands in it. */
const CONDITION = /\b(if|once|when|before|until|unless|after you)\b/i

/** Prose only: quoted text, code and tables are not the agent speaking. */
function sentences(answer: string): string[] {
  return answer
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`[^`]*`/g, ' it ')
    .replace(/^\s*(>|\|).*$/gm, ' ')
    .replace(/["“][^"”]{12,}["”]/g, ' it ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((line) => line.replace(/^[\s\-*#\d.)]+/, '').trim())
    .filter((line) => line.length > 3 && !line.endsWith('?'))
}

export function claimsIn(answer: string): Array<{ deed: Deed; words: string }> {
  const found: Array<{ deed: Deed; words: string }> = []
  for (const line of sentences(answer)) {
    if (CONDITION.test(line)) continue
    for (const part of line.split(/[,;:]\s+|\s+(?:but|so)\s+/)) {
      if (NOT_CLAIMED.test(part)) continue
      const hit = DEEDS.find(({ deed, said }) => said.test(part) && (deed === 'tested' || DONE_VOICE.test(part)))
      if (!hit) continue
      found.push({ deed: hit.deed, words: line.length > 160 ? `${line.slice(0, 157)}…` : line })
      break
    }
  }
  return found
}

/** What the person asked to have done, when the message is a plain request. */
export function askedDeed(message: string): Deed | null {
  const line = message.trim().split('\n')[0] ?? ''
  const plain = line.replace(/^(hey|hi|hello|ok|okay|please|now|and|then|,|\s)+/i, '').replace(/^(can|could|would) you (please )?/i, '')
  if (/^(how|what|why|when|where|who|which|should|do i|is |are )/i.test(plain)) return null
  if (/\b(draft|template|example|don't|do not|without sending)\b/i.test(plain)) return null
  const first = plain.split(/\s+/)[0] ?? ''
  for (const { deed, asked } of DEEDS) if (asked?.test(first)) return deed
  return null
}

const MONEY = /(?:[₹$€£¥]|\b(?:rs\.?|inr|usd|eur|gbp|aed)\s?)\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:rupees|dollars|euros|pounds)\b/gi
const number = (text: string): string => String(Number(text.replace(/,/g, '')))

function amountsIn(text: string): string[] {
  return [...text.matchAll(MONEY)].map((hit) => number(hit[1] ?? hit[2] ?? '')).filter((n) => n !== 'NaN' && n !== '0')
}

function numbersIn(text: string): Set<string> {
  return new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map(number))
}

/* --------------------------------------------------------- one turn's record */

const UNKNOWN_END = /\b(time[d]?[ -]?out|timeout|etimedout|econnreset|econnaborted|socket hang up|network error|fetch failed|connection (was )?(reset|closed|lost)|50[234])\b/i
const AGAIN = /\b(again|resend|re-send|one more time|repeat|duplicate|another copy)\b/i
const OUT_DEEDS: ReadonlySet<Deed> = new Set(['sent', 'paid', 'booked', 'posted'])
const MAX_SOURCE_CHARS = 400_000

interface Did {
  tool: string
  reach: Reach
  ok: boolean
}

export class OutcomeRecord {
  private readonly rules: SpaceRules
  private readonly did: Did[] = []
  private source: string
  private readonly unknown = new Map<string, { about: string; looked: boolean }>()
  /** repeats the person has been asked about since they were held */
  private readonly held = new Map<string, boolean>()
  private outTried = false
  private spokeUp = false

  constructor(
    private readonly input: {
      engineId: EngineId
      asked: string
      /** earlier turns: amounts quoted from them are traceable too */
      history?: string
      book?: SentBook
      now?: () => number
    }
  ) {
    this.rules = rulesFor(input.engineId)
    this.source = `${input.asked}\n${input.history ?? ''}`
  }

  /** Words for the model before it starts, only when there is work to finish. */
  finishLine(): string | null {
    const words = this.input.asked.trim()
    if (words.length < 12 || /^(hi|hello|hey|thanks|thank you|ok|okay)\b.{0,20}$/i.test(words)) return null
    return `[FINISH LINE] ${this.rules.finish}`
  }

  /** A reason to hold this call back, or null to let it through. */
  before(tool: string, args: Record<string, unknown>): string | null {
    if (reachOf(tool, args) !== 'out') return null
    const item = sendableOf(tool, args)
    const exact = item?.key ?? exactKey(tool, args)
    const open = this.unknown.get(exact)
    if (open && !open.looked) {
      return (
        `The last try${open.about ? ` for ${open.about}` : ''} ended without an answer, so it may have gone through. ` +
        'Look it up first with a tool that only reads (the sent folder, the record, the order). Send it again only if it is not there'
      )
    }
    if (!item || !this.input.book || AGAIN.test(this.input.asked) || this.held.get(item.key)) return null
    const last = this.input.book.last(item.key)
    if (last === null) return null
    const hours = (this.now() - last) / 3_600_000
    if (hours >= (item.money ? this.rules.moneyHours : this.rules.messageHours)) return null
    this.held.set(item.key, false)
    return (
      `The same thing already went out${item.about ? ` for ${item.about}` : ''} ${ago(hours)}. ` +
      'Ask the person with ask_user whether to send it a second time, and go on only if they say yes'
    )
  }

  after(tool: string, args: Record<string, unknown>, result: { ok: boolean; output?: unknown; error?: string }): void {
    const reach = reachOf(tool, args)
    this.did.push({ tool, reach, ok: result.ok })
    if (result.ok && this.source.length < MAX_SOURCE_CHARS) {
      this.source += `\n${typeof result.output === 'string' ? result.output : (JSON.stringify(result.output) ?? '')}`
    }
    if (tool === 'ask_user') {
      this.spokeUp = true
      if (result.ok) for (const key of this.held.keys()) this.held.set(key, true)
    }
    if (reach === 'read') {
      if (result.ok) for (const open of this.unknown.values()) open.looked = true
      return
    }
    if (reach !== 'out') return
    this.outTried = true
    const item = sendableOf(tool, args)
    const key = item?.key ?? exactKey(tool, args)
    if (result.ok) {
      this.unknown.delete(key)
      if (item) this.input.book?.add(item.key, this.now())
    } else if (UNKNOWN_END.test(result.error ?? '')) {
      this.unknown.set(key, { about: item?.about ?? '', looked: false })
    }
  }

  /** Hold the finished answer against the record. */
  check(answer: string): AnswerCheck {
    const unbacked = claimsIn(answer).filter((claim) => !this.backs(claim.deed)).map((claim) => claim.words)
    const asked = askedDeed(this.input.asked)
    const undone =
      asked !== null && OUT_DEEDS.has(asked) && !this.outTried && !this.spokeUp && unbacked.length === 0 && !/\?\s*$/.test(answer.trim()) && !NOT_CLAIMED.test(answer) && !CONDITION.test(answer)
        ? asked
        : null
    let untraced: string[] = []
    if (this.rules.traceAmounts) {
      const known = numbersIn(this.source)
      untraced = [...new Set(amountsIn(answer))].filter((amount) => !known.has(amount))
    }
    const open = [...this.unknown.values()].filter((item) => !item.looked)
    return {
      unbacked: [...new Set(unbacked)].slice(0, 5),
      ...(undone ? { undone } : {}),
      ...(untraced.length > 0 ? { untraced: untraced.slice(0, 8) } : {}),
      ...(open.length > 0 ? { unanswered: open.length } : {}),
      looked: this.did.filter((item) => item.ok && item.reach === 'read').length,
      changed: this.did.filter((item) => item.ok && item.reach === 'here').length,
      sent: this.did.filter((item) => item.ok && item.reach === 'out').length
    }
  }

  private backs(deed: Deed): boolean {
    const good = this.did.filter((item) => item.ok)
    const helpers = good.some((item) => /^(delegate_|teammate)/.test(item.tool))
    const shell = good.some((item) => /^(run_command|run_checks|studio_|job_output)/.test(item.tool))
    if (helpers) return true
    if (deed === 'tested') return shell
    if (OUT_DEEDS.has(deed)) return good.some((item) => item.reach === 'out') || shell
    return good.some((item) => item.reach !== 'read')
  }

  private now(): number {
    return this.input.now?.() ?? Date.now()
  }
}

/** The exact points to settle, as one instruction; null when all is in order. */
export function nudgeFor(check: AnswerCheck): string | null {
  const points: string[] = []
  for (const words of check.unbacked) {
    points.push(`You wrote “${words}”, and no tool result in this turn shows that. Do it now, show where it is recorded, or take the sentence out.`)
  }
  if (check.undone) points.push('You were asked to do something that reaches other people, and nothing went out. Do it, or say plainly what is stopping you.')
  if (check.untraced?.length) {
    points.push(`These amounts are in the answer but in no source you read: ${check.untraced.join(', ')}. Copy them from the record, or show what you worked them out from.`)
  }
  if (check.unanswered) points.push('A call that reaches other people ended without an answer. Look up whether it went through and say which it was.')
  return points.length > 0 ? points.join(' ') : null
}

function exactKey(tool: string, args: Record<string, unknown>): string {
  return createHash('sha256').update(`${tool}\u0000${JSON.stringify(flatten(args).sort())}`).digest('hex')
}

function ago(hours: number): string {
  if (hours < 1) return 'less than an hour ago'
  if (hours < 36) return `${Math.round(hours)} ${Math.round(hours) === 1 ? 'hour' : 'hours'} ago`
  return `${Math.round(hours / 24)} days ago`
}
