/**
 * The owner's desk: the few lists a person who runs a business looks at every
 * morning, and the arithmetic that turns them into "what needs you today".
 *
 * Everything here is pure and shared, so the page, the agent's tools and the
 * morning brief can never disagree about a number.
 */

export const DESK_KINDS = ['order', 'money', 'quote', 'stock', 'machine', 'promise', 'renewal'] as const
export type DeskKind = (typeof DESK_KINDS)[number]

export interface DeskChase {
  count: number
  lastAt: string
  /** The day the desk brings it up again if nothing has moved. */
  nextOn: string
  taskId?: string
}

export interface DeskRow {
  id: string
  kind: DeskKind
  /** Customer, item, machine, what was promised, or what renews. */
  name: string
  /** Order, invoice or quote number. */
  ref?: string
  amount?: number
  /** Promised, payment, promise or renewal day; for a quote, the day it was sent;
   *  for a machine, the day it stopped. `YYYY-MM-DD`, no clock and no zone. */
  day?: string
  qty?: number
  /** Stock: the level to reorder at. */
  min?: number
  /** Machine: hours lost. */
  hours?: number
  /** Who to talk to: an email, a phone number or a name. */
  contact?: string
  note?: string
  closedOn?: string
  chase?: DeskChase
  /** The file a row was read from. Absent when it was typed or an agent wrote it. */
  source?: string
  by?: 'person' | 'agent' | 'file'
  createdAt: string
  updatedAt: string
}

export type DeskRowInput = Pick<DeskRow, 'kind' | 'name'> &
  Partial<Pick<DeskRow, 'id' | 'ref' | 'amount' | 'day' | 'qty' | 'min' | 'hours' | 'contact' | 'note'>> & {
    /** Boxes the person emptied on a line that is already there. */
    clear?: DeskClearable[]
  }

export const DESK_CLEARABLE = ['ref', 'amount', 'day', 'qty', 'min', 'hours', 'contact', 'note'] as const
export type DeskClearable = (typeof DESK_CLEARABLE)[number]

export interface DeskSettings {
  /** ISO 4217. */
  currency: string
  /** A quote with no answer for this many days is quiet. */
  quietDays: number
}

/** What the owner said about a finished job, kept beside the machine's own checks. */
export interface ProofSignoff {
  verdict: 'accepted' | 'returned'
  note?: string
  at: string
}

export interface DeskView {
  settings: DeskSettings
  rows: DeskRow[]
  signoffs: Record<string, ProofSignoff>
}

export const DESK_DEFAULTS: DeskSettings = { currency: 'USD', quietDays: 7 }

export type DeskField = 'name' | 'ref' | 'amount' | 'day' | 'qty' | 'min' | 'hours' | 'contact' | 'note' | 'closed'
export type DeskMapping = Partial<Record<DeskField, number>>
export type DayOrder = 'dmy' | 'mdy'

/** A file that was opened and understood, but not yet written to the desk. */
export interface DeskFilePreview {
  token: string
  file: string
  sheet?: string
  headers: string[]
  sample: string[][]
  total: number
  kind: DeskKind
  mapping: DeskMapping
  dayOrder: DayOrder
  /** True when no date in the column settles which number is the day. */
  dayOrderUnsure: boolean
}

export interface DeskImportResult {
  added: number
  updated: number
  skipped: number
  /** Why rows were left out, in words, at most a few. */
  reasons: string[]
}

/* ------------------------------------------------------------------ days -- */

const DAY = 86_400_000

export function dayNumber(day: string): number {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  return Math.round(Date.UTC(year, month - 1, date) / DAY)
}

/** Days from `today` to `day`; negative when it has passed. */
export function daysUntil(day: string, today: string): number {
  return dayNumber(day) - dayNumber(today)
}

/** The calendar day where the person is, not in UTC. */
export function localDay(at: Date = new Date()): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}

export function addDays(day: string, count: number): string {
  return new Date((dayNumber(day) + count) * DAY).toISOString().slice(0, 10)
}

export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value
}

/* ----------------------------------------------------------------- brief -- */

export type DeskTone = 'late' | 'soon' | 'quiet'

export interface DeskLine {
  /** The rows behind the line, most pressing first. */
  rows: string[]
  kind: DeskKind
  tone: DeskTone
  title: string
  detail: string
  amount?: number
}

export interface DeskBrief {
  today: string
  empty: boolean
  /** Unpaid money by how late it is. */
  owed: { total: number; notDue: number; d30: number; d60: number; older: number; late: number; count: number }
  orders: { open: number; late: number; thisWeek: number; value: number }
  quotes: { open: number; quiet: number; value: number }
  stock: { low: number; watched: number }
  /** Hours lost in the last seven days, and in the seven before. */
  machines: { hours: number; before: number; worst: string | null; stopped: number }
  promises: { open: number; late: number }
  renewals: { soon: number; value: number }
  lines: DeskLine[]
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/** The rows of one kind that still want attention, most pressing first. */
export function openRows(rows: readonly DeskRow[], kind: DeskKind): DeskRow[] {
  return rows
    .filter((row) => row.kind === kind && !row.closedOn)
    .sort((a, b) => (a.day ?? '9999-12-31').localeCompare(b.day ?? '9999-12-31') || (b.amount ?? 0) - (a.amount ?? 0))
}

/** A chased row stays quiet until its next day comes. */
export function isResting(row: DeskRow, today: string): boolean {
  return row.chase !== undefined && daysUntil(row.chase.nextOn, today) > 0
}

export function readBrief(view: Pick<DeskView, 'rows' | 'settings'>, today: string): DeskBrief {
  const { rows, settings } = view
  const until = (row: DeskRow): number => (row.day ? daysUntil(row.day, today) : Infinity)
  const lines: DeskLine[] = []

  const money = openRows(rows, 'money')
  const owed = { total: 0, notDue: 0, d30: 0, d60: 0, older: 0, late: 0, count: money.length }
  for (const row of money) {
    const amount = row.amount ?? 0
    const late = -until(row)
    owed.total += amount
    if (late <= 0) owed.notDue += amount
    else {
      owed.late += amount
      if (late <= 30) owed.d30 += amount
      else if (late <= 60) owed.d60 += amount
      else owed.older += amount
    }
  }
  /* one customer with six late invoices is one phone call, not six lines */
  const byCustomer = new Map<string, DeskRow[]>()
  for (const row of money) {
    if (until(row) >= 0 || isResting(row, today)) continue
    const key = row.name.trim().toLowerCase()
    byCustomer.set(key, [...(byCustomer.get(key) ?? []), row])
  }
  for (const group of byCustomer.values()) {
    const oldest = -until(group[0]!)
    lines.push({
      kind: 'money',
      tone: 'late',
      rows: group.map((row) => row.id),
      title: `${group[0]!.name} has not paid`,
      detail: `${plural(group.length, 'invoice')}, oldest ${plural(oldest, 'day')} late`,
      amount: sum(group.map((row) => row.amount ?? 0))
    })
  }

  const orders = openRows(rows, 'order')
  for (const row of orders) {
    const left = until(row)
    if (left > 3 || isResting(row, today)) continue
    lines.push({
      kind: 'order',
      tone: left < 0 ? 'late' : 'soon',
      rows: [row.id],
      title: `${row.name}${row.ref ? `, order ${row.ref}` : ''}`,
      detail:
        left < 0 ? `${plural(-left, 'day')} past the promised day` : left === 0 ? 'Promised for today' : `Promised in ${plural(left, 'day')}`,
      ...(row.amount === undefined ? {} : { amount: row.amount })
    })
  }

  const quotes = openRows(rows, 'quote')
  const quiet = quotes.filter((row) => -until(row) >= settings.quietDays && until(row) !== Infinity)
  for (const row of quiet) {
    if (isResting(row, today)) continue
    lines.push({
      kind: 'quote',
      tone: 'quiet',
      rows: [row.id],
      title: `${row.name} has not answered the quote`,
      detail: `Sent ${plural(-until(row), 'day')} ago`,
      ...(row.amount === undefined ? {} : { amount: row.amount })
    })
  }

  const stock = openRows(rows, 'stock')
  const low = stock.filter((row) => row.min !== undefined && (row.qty ?? 0) <= row.min)
  for (const row of low) {
    if (isResting(row, today)) continue
    lines.push({
      kind: 'stock',
      tone: (row.qty ?? 0) <= 0 ? 'late' : 'soon',
      rows: [row.id],
      title: (row.qty ?? 0) <= 0 ? `Out of ${row.name}` : `${row.name} is running low`,
      detail: `${row.qty ?? 0} left, reorder at ${row.min}`
    })
  }

  /* a stoppage counts on the day it happened whether or not it is fixed */
  const stops = rows.filter((row) => row.kind === 'machine' && row.day)
  const lost = (from: number, to: number): DeskRow[] =>
    stops.filter((row) => {
      const back = -until(row)
      return back >= from && back < to
    })
  const week = lost(0, 7)
  const byMachine = new Map<string, number>()
  for (const row of week) byMachine.set(row.name, (byMachine.get(row.name) ?? 0) + (row.hours ?? 0))
  const worst = [...byMachine].sort((a, b) => b[1] - a[1])[0]
  const stopped = openRows(rows, 'machine')
  /* one machine that stopped twice is one machine to fix */
  const halted = new Map<string, DeskRow[]>()
  for (const row of stopped) {
    if (isResting(row, today)) continue
    const key = row.name.trim().toLowerCase()
    halted.set(key, [...(halted.get(key) ?? []), row])
  }
  for (const group of halted.values()) {
    const hours = sum(group.map((row) => row.hours ?? 0))
    const reasons = [...new Set(group.map((row) => row.note).filter(Boolean))]
    lines.push({
      kind: 'machine',
      tone: 'late',
      rows: group.map((row) => row.id),
      title: `${group[0]!.name} is stopped`,
      detail:
        [...reasons, hours > 0 ? `${plural(hours, 'hour')} lost${group.length > 1 ? ` over ${group.length} stops` : ''}` : null]
          .filter(Boolean)
          .join(', ') || 'No reason written down'
    })
  }

  const promises = openRows(rows, 'promise')
  for (const row of promises) {
    const left = until(row)
    if (left > 1 || isResting(row, today)) continue
    lines.push({
      kind: 'promise',
      tone: left < 0 ? 'late' : 'soon',
      rows: [row.id],
      title: row.name,
      detail: `${row.contact ? `${row.contact}, due ` : 'Due '}${left < 0 ? `${plural(-left, 'day')} ago` : left === 0 ? 'today' : 'tomorrow'}`
    })
  }

  const renewals = openRows(rows, 'renewal').filter((row) => until(row) <= 30)
  for (const row of renewals) {
    const left = until(row)
    if (isResting(row, today)) continue
    lines.push({
      kind: 'renewal',
      tone: left < 0 ? 'late' : left <= 7 ? 'soon' : 'quiet',
      rows: [row.id],
      title: `${row.name} renews`,
      detail: left < 0 ? `${plural(-left, 'day')} ago` : left === 0 ? 'Today' : `In ${plural(left, 'day')}`,
      ...(row.amount === undefined ? {} : { amount: row.amount })
    })
  }

  const weight: Record<DeskTone, number> = { late: 0, soon: 1, quiet: 2 }
  const rank: Record<DeskKind, number> = { machine: 0, order: 1, money: 2, promise: 3, stock: 4, quote: 5, renewal: 6 }
  lines.sort((a, b) => weight[a.tone] - weight[b.tone] || (b.amount ?? 0) - (a.amount ?? 0) || rank[a.kind] - rank[b.kind])

  return {
    today,
    empty: rows.length === 0,
    owed,
    orders: {
      open: orders.length,
      late: orders.filter((row) => until(row) < 0).length,
      thisWeek: orders.filter((row) => until(row) >= 0 && until(row) <= 7).length,
      value: sum(orders.map((row) => row.amount ?? 0))
    },
    quotes: { open: quotes.length, quiet: quiet.length, value: sum(quotes.map((row) => row.amount ?? 0)) },
    stock: { low: low.length, watched: stock.length },
    machines: {
      hours: sum(week.map((row) => row.hours ?? 0)),
      before: sum(lost(7, 14).map((row) => row.hours ?? 0)),
      worst: worst && worst[1] > 0 ? worst[0] : null,
      stopped: new Set(stopped.map((row) => row.name.trim().toLowerCase())).size
    },
    promises: { open: promises.length, late: promises.filter((row) => until(row) < 0).length },
    renewals: { soon: renewals.length, value: sum(renewals.map((row) => row.amount ?? 0)) },
    lines
  }
}

/* ----------------------------------------------------------------- proof -- */

/** How a finished job stands. Only an outside check earns `kept`. */
export type ProofStanding = 'kept' | 'missed' | 'unsure' | 'unchecked' | 'broken'

export interface ProofEntry {
  taskId: string
  title: string
  agentId?: string
  /** When the job ended. */
  at: string
  startedAt: string
  standing: ProofStanding
  /** The finish line, when one was set. */
  finish?: string
  steps: number
  journalOk: boolean | null
  checks: Array<{ what: string; result: 'pass' | 'fail' | 'inconclusive'; evidence: string; hash?: string }>
  /** Files the job made or changed. */
  files: string[]
  /** What it said when it finished, cut to a few lines. */
  said?: string
}

export interface FinishLineInput {
  taskId: string
  /** The promise, in the person's words. */
  what: string
  checks: Array<{ what: string; kind: 'file' | 'person'; file?: string }>
}

export interface DeskApi {
  get: () => Promise<DeskView>
  save: (row: DeskRowInput) => Promise<DeskView>
  close: (input: { id: string; closed: boolean }) => Promise<DeskView>
  remove: (input: { id: string }) => Promise<DeskView>
  /** Records that a row was followed up, and rests it until `nextOn`. */
  chased: (input: { ids: string[]; nextOn: string; taskId?: string }) => Promise<DeskView>
  settings: (input: Partial<DeskSettings>) => Promise<DeskView>
  /** Asks for a file and reads it. Null when the person changed their mind. */
  openFile: () => Promise<DeskFilePreview | null>
  importFile: (input: { token: string; kind: DeskKind; mapping: DeskMapping; dayOrder: DayOrder }) => Promise<DeskImportResult & { view: DeskView }>
  proof: () => Promise<ProofEntry[]>
  /** Gives a job its finish line. The app checks it when the job ends. */
  finishLine: (input: FinishLineInput) => Promise<{ goalId: string }>
  signoff: (input: { taskId: string; verdict: 'accepted' | 'returned' | null; note?: string }) => Promise<DeskView>
}
