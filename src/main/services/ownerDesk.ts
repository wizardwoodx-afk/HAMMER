/**
 * The owner's desk on disk, and the reader that fills it from the files a
 * business already has: a CSV or Excel export of orders, unpaid invoices,
 * quotes, stock or machine stops.
 *
 *   <root>/desk/desk.json      { version, settings, rows, signoffs }
 *
 * One writer, rewritten atomically after every change. A file that cannot be
 * read is moved aside and named in the error, never silently replaced.
 */
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import {
  DESK_DEFAULTS,
  addDays,
  isDay,
  localDay,
  type DayOrder,
  type DeskField,
  type DeskFilePreview,
  type DeskImportResult,
  type DeskKind,
  type DeskMapping,
  type DeskRow,
  type DeskRowInput,
  type DeskSettings,
  type DeskView,
  type ProofSignoff
} from '@shared/desk'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId } from '../util'

const MAX_ROWS = 20_000
const MAX_FILE_BYTES = 25 * 1024 * 1024
const MAX_FILE_ROWS = 10_000
/** How many opened files may wait for an answer at once. */
const MAX_WAITING = 4

interface DeskState extends DeskView {
  version: 1
}

interface WaitingFile {
  file: string
  headers: string[]
  body: string[][]
}

/* ------------------------------------------------------------- reading --- */

/** RFC 4180 with the separator worked out from the header line. */
export function parseDelimited(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '')
  const head = source.slice(0, source.search(/\r?\n/) < 0 ? undefined : source.search(/\r?\n/))
  const separator = [',', ';', '\t', '|'].sort((a, b) => head.split(b).length - head.split(a).length)[0]!
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"'
        index += 1
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && cell === '') quoted = true
    else if (char === separator) {
      row.push(cell.trim())
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(cell.trim())
      if (row.some(Boolean)) rows.push(row)
      row = []
      cell = ''
    } else cell += char
  }
  row.push(cell.trim())
  if (row.some(Boolean)) rows.push(row)
  return rows
}

/** "1,20,500.00", "1.234,56", "(500)", "₹ 4 200" and "-12" all mean a number. */
export function readAmount(value: string): number | null {
  let text = value.trim()
  if (!text) return null
  const negative = /^\(.*\)$/.test(text) || /^-|-$/.test(text) || /\bcr\b/i.test(text)
  text = text.replace(/[^\d.,]/g, '')
  if (!/\d/.test(text)) return null
  const comma = text.lastIndexOf(',')
  const point = text.lastIndexOf('.')
  if (comma > point) {
    /* a comma that comes last is a decimal mark only with one or two digits after it */
    const tail = text.length - comma - 1
    text = tail <= 2 && text.indexOf(',') === comma ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '').replace(/\.(?=.*\.)/g, '')
  } else {
    text = text.replace(/,/g, '')
    if ((text.match(/\./g) ?? []).length > 1) text = text.replace(/\./g, '')
  }
  const number = Number(text)
  return Number.isFinite(number) ? (negative ? -number : number) : null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

export function readDay(value: string, order: DayOrder): string | null {
  const text = value.trim()
  const made = (year: number, month: number, date: number): string | null => {
    const full = year < 100 ? 2000 + year : year
    const day = `${full}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`
    return isDay(day) ? day : null
  }
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text)
  if (iso) return made(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  const plain = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})/.exec(text)
  if (plain) {
    const [first, second, year] = [Number(plain[1]), Number(plain[2]), Number(plain[3])]
    return order === 'dmy' ? made(year, second, first) : made(year, first, second)
  }
  const named = /^(\d{1,2})[-/. ]?([a-z]{3})[a-z]*[-/. ,]*(\d{2,4})/i.exec(text)
  if (named) return made(Number(named[3]), MONTHS.indexOf(named[2]!.toLowerCase()) + 1, Number(named[1]))
  const american = /^([a-z]{3})[a-z]*[-/. ]*(\d{1,2})[-/. ,]+(\d{4})/i.exec(text)
  if (american) return made(Number(american[3]), MONTHS.indexOf(american[1]!.toLowerCase()) + 1, Number(american[2]))
  return null
}

/** Which number is the day. Only a number above twelve settles it. */
export function readDayOrder(values: readonly string[]): { order: DayOrder; unsure: boolean } {
  let slashed = false
  for (const value of values) {
    const match = /^(\d{1,2})[-/. ](\d{1,2})[-/. ]\d{2,4}/.exec(value.trim())
    if (!match) continue
    slashed = true
    if (Number(match[1]) > 12) return { order: 'dmy', unsure: false }
    if (Number(match[2]) > 12) return { order: 'mdy', unsure: false }
  }
  return { order: 'dmy', unsure: slashed }
}

/* What people call these columns, the most telling name first: "balance due" is
   what is owed even when "total amount" sits beside it. */
const WORDS: Record<DeskField, readonly string[]> = {
  name: ['customer name', 'customer', 'client', 'party name', 'party', 'buyer', 'account name', 'item name', 'item description', 'item', 'material', 'part name', 'product', 'machine name', 'machine', 'equipment', 'asset', 'vendor', 'supplier', 'subscription', 'policy', 'service', 'description', 'task', 'action', 'name'],
  ref: ['invoice number', 'invoice no', 'invoice', 'order number', 'order no', 'po number', 'po no', 'sales order', 'work order', 'job no', 'job', 'quote no', 'quotation no', 'bill no', 'voucher no', 'reference', 'part number', 'part no', 'sku', 'item code', 'ref', 'number', 'no.', 'id'],
  amount: ['balance due', 'amount due', 'outstanding amount', 'outstanding', 'open balance', 'pending amount', 'pending', 'balance', 'total amount', 'grand total', 'order value', 'quote value', 'amount', 'value', 'total', 'price', 'cost'],
  day: ['due date', 'promised date', 'promise date', 'delivery date', 'ship date', 'required date', 'renewal date', 'expiry date', 'expires', 'sent date', 'quote date', 'quotation date', 'stop date', 'due on', 'due', 'delivery', 'date'],
  qty: ['quantity on hand', 'qty on hand', 'on hand', 'current stock', 'closing stock', 'in stock', 'balance qty', 'quantity', 'qty', 'stock'],
  min: ['reorder level', 'reorder point', 'reorder', 'minimum stock', 'min stock', 'min qty', 'minimum', 'safety stock', 'min'],
  hours: ['downtime hours', 'hours lost', 'lost hours', 'downtime', 'duration', 'stoppage', 'hours', 'hrs'],
  contact: ['contact email', 'email', 'e-mail', 'phone', 'mobile', 'contact person', 'contact', 'owner', 'responsible', 'assigned to', 'who'],
  note: ['reason', 'remarks', 'remark', 'notes', 'note', 'comment', 'cause'],
  closed: ['paid on', 'closed on', 'delivered on', 'shipped on', 'fixed on', 'completed on', 'status']
}

const plainHeader = (header: string): string => header.toLowerCase().replace(/[_/()#:-]+/g, ' ').replace(/\s+/g, ' ').trim()

export function guessMapping(headers: readonly string[]): DeskMapping {
  const plain = headers.map(plainHeader)
  const offers: Array<{ field: DeskField; column: number; score: number }> = []
  for (const field of Object.keys(WORDS) as DeskField[]) {
    WORDS[field].forEach((word, rank) => {
      plain.forEach((header, column) => {
        const whole = header === word
        if (whole || new RegExp(`(^| )${word.replace(/[.]/g, '\\.')}( |$)`).test(header)) {
          offers.push({ field, column, score: 20 * (1 - rank / WORDS[field].length) + word.length / 2 + (whole ? 20 : 0) })
        }
      })
    })
  }
  offers.sort((a, b) => b.score - a.score)
  const mapping: DeskMapping = {}
  const taken = new Set<number>()
  for (const { field, column } of offers) {
    if (mapping[field] !== undefined || taken.has(column)) continue
    mapping[field] = column
    taken.add(column)
  }
  return mapping
}

export function guessKind(file: string, headers: readonly string[]): DeskKind {
  const text = `${plainHeader(basename(file).replace(/\.\w+$/, ''))} | ${headers.map(plainHeader).join(' | ')}`
  const scores: Array<[DeskKind, RegExp]> = [
    ['machine', /downtime|machine|breakdown|stoppage|hours lost/g],
    ['stock', /reorder|on hand|stock|inventory|safety/g],
    ['quote', /quot|estimate|rfq/g],
    ['money', /invoice|outstanding|receivable|balance due|amount due|aging|ageing|overdue|voucher/g],
    ['renewal', /renew|subscription|licen[cs]e|policy|expir/g],
    ['promise', /action|assigned|responsible|minutes|meeting/g],
    ['order', /order|deliver|ship|dispatch|promised/g]
  ]
  let best: DeskKind = 'order'
  let most = 0
  for (const [kind, words] of scores) {
    const found = (text.match(words) ?? []).length
    if (found > most) {
      best = kind
      most = found
    }
  }
  return best
}

async function readSheet(path: string): Promise<{ rows: string[][]; sheet?: string }> {
  const size = (await stat(path)).size
  if (size > MAX_FILE_BYTES) throw new Error('That file is larger than 25 MB. Export only the open lines and try again.')
  const kind = extname(path).toLowerCase()
  if (kind === '.csv' || kind === '.tsv' || kind === '.txt') return { rows: parseDelimited(await readFile(path, 'utf8')) }
  if (kind !== '.xlsx') throw new Error('Choose a CSV or an Excel .xlsx file.')
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(path)
  const sheet = [...book.worksheets].sort((a, b) => b.actualRowCount - a.actualRowCount)[0]
  if (!sheet) throw new Error('That workbook has no sheets.')
  const rows: string[][] = []
  sheet.eachRow((row) => {
    if (rows.length > MAX_FILE_ROWS + 10) return
    const cells: string[] = []
    for (let column = 1; column <= Math.min(sheet.columnCount, 60); column += 1) {
      const cell = row.getCell(column)
      const value = cell.value
      cells.push(
        value instanceof Date ? value.toISOString().slice(0, 10)
          : typeof value === 'number' ? String(value)
          : value !== null && typeof value === 'object' && 'result' in value
            ? value.result instanceof Date ? value.result.toISOString().slice(0, 10) : String(value.result ?? '')
            : (cell.text ?? '').trim()
      )
    }
    if (cells.some(Boolean)) rows.push(cells)
  })
  return { rows, sheet: sheet.name }
}

/** Exports often carry a title above the table; the header is the first row with several words in it. */
export function splitHeader(rows: string[][]): { headers: string[]; body: string[][] } {
  const at = rows.slice(0, 12).findIndex((row) => row.filter((cell) => /[a-z]/i.test(cell)).length >= Math.min(3, Math.max(2, ...rows.slice(0, 12).map((r) => r.filter(Boolean).length))))
  if (at < 0) throw new Error('No column names were found in that file. The first row should name the columns.')
  const headers = rows[at]!.map((cell, index) => cell || `Column ${index + 1}`)
  /* a totals line at the bottom is not a customer */
  const body = rows.slice(at + 1).filter((row) => !/^(grand )?total\b/i.test(row.find(Boolean) ?? ''))
  return { headers, body }
}

const CLOSED = /^(paid|closed|delivered|shipped|dispatched|complete|completed|done|won|lost|cancelled|canceled|fixed|resolved)\b/i

/* --------------------------------------------------------------- store --- */

export class OwnerDesk {
  private state: DeskState | null = null
  private queue: Promise<void> = Promise.resolve()
  private waiting = new Map<string, WaitingFile>()

  constructor(private readonly root: () => string = () => join(getPaths().root, 'desk')) {}

  private filePath(): string {
    return join(this.root(), 'desk.json')
  }

  private load(): DeskState {
    if (this.state) return this.state
    const path = this.filePath()
    if (!existsSync(path)) {
      this.state = { version: 1, settings: { ...DESK_DEFAULTS }, rows: [], signoffs: {} }
      return this.state
    }
    try {
      const read = JSON.parse(readFileSync(path, 'utf8')) as Partial<DeskState>
      if (!Array.isArray(read.rows)) throw new Error('no rows')
      this.state = {
        version: 1,
        settings: { ...DESK_DEFAULTS, ...read.settings },
        rows: read.rows,
        signoffs: read.signoffs ?? {}
      }
    } catch {
      const aside = `${path}.unreadable-${Date.now()}`
      renameSync(path, aside)
      throw new Error(`The desk file could not be read. It was kept as ${basename(aside)}; open the desk again to start fresh.`)
    }
    return this.state
  }

  view(): DeskView {
    const { settings, rows, signoffs } = this.load()
    return structuredClone({ settings, rows, signoffs })
  }

  private async commit(): Promise<DeskView> {
    const path = this.filePath()
    mkdirSync(dirname(path), { recursive: true })
    const snapshot = JSON.stringify(this.load(), null, 1)
    const write = (): Promise<void> => atomicWriteFile(path, snapshot)
    this.queue = this.queue.then(write, write)
    await this.queue
    return this.view()
  }

  private put(input: DeskRowInput, by: DeskRow['by'], source?: string): 'added' | 'updated' {
    const state = this.load()
    const name = input.name.trim()
    if (!name) throw new Error('Give it a name first.')
    if (input.day !== undefined && !isDay(input.day)) throw new Error(`"${input.day}" is not a day. Write it as YYYY-MM-DD.`)
    const now = new Date().toISOString()
    const same = (a?: string, b?: string): boolean => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
    const old = input.id
      ? state.rows.find((row) => row.id === input.id)
      : state.rows.find(
          (row) =>
            row.kind === input.kind &&
            (input.ref ? same(row.ref, input.ref) && same(row.name, name) : !row.ref && same(row.name, name) && (row.kind === 'stock' || row.day === input.day))
        )
    if (input.id && !old) throw new Error('That line is no longer on the desk.')
    const { id: _id, clear, ...fields } = input
    const clean = Object.fromEntries(Object.entries({ ...fields, name }).filter(([, value]) => value !== undefined && value !== '')) as unknown as DeskRowInput
    if (old) {
      Object.assign(old, clean, { updatedAt: now }, source ? { source } : {})
      /* a field emptied by hand really is empty */
      if (input.id) for (const key of clear ?? []) delete old[key]
      return 'updated'
    }
    if (state.rows.length >= MAX_ROWS) throw new Error('The desk is full. Remove closed lines first.')
    state.rows.push({ ...clean, id: newId('desk'), createdAt: now, updatedAt: now, ...(by ? { by } : {}), ...(source ? { source } : {}) })
    return 'added'
  }

  async save(input: DeskRowInput, by: DeskRow['by'] = 'person'): Promise<DeskView> {
    this.put(input, by)
    return this.commit()
  }

  private find(id: string): DeskRow {
    const row = this.load().rows.find((entry) => entry.id === id)
    if (!row) throw new Error('That line is no longer on the desk.')
    return row
  }

  async close(id: string, closed: boolean): Promise<DeskView> {
    const row = this.find(id)
    if (closed) row.closedOn = localDay()
    else delete row.closedOn
    row.updatedAt = new Date().toISOString()
    return this.commit()
  }

  async remove(id: string): Promise<DeskView> {
    this.find(id)
    const state = this.load()
    state.rows = state.rows.filter((row) => row.id !== id)
    return this.commit()
  }

  async chased(ids: readonly string[], nextOn: string, taskId?: string): Promise<DeskView> {
    if (!isDay(nextOn)) throw new Error('Choose the day to look again.')
    for (const id of ids) {
      const row = this.find(id)
      row.chase = {
        count: (row.chase?.count ?? 0) + 1,
        lastAt: new Date().toISOString(),
        nextOn,
        ...(taskId ? { taskId } : {})
      }
    }
    return this.commit()
  }

  async settings(input: Partial<DeskSettings>): Promise<DeskView> {
    Object.assign(this.load().settings, Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)))
    return this.commit()
  }

  async signoff(taskId: string, verdict: ProofSignoff['verdict'] | null, note?: string): Promise<DeskView> {
    const { signoffs } = this.load()
    if (verdict === null) delete signoffs[taskId]
    else signoffs[taskId] = { verdict, at: new Date().toISOString(), ...(note?.trim() ? { note: note.trim() } : {}) }
    return this.commit()
  }

  /** Reads a file and says what it thinks is in it. Writes nothing. */
  async preview(path: string): Promise<DeskFilePreview> {
    const { rows, sheet } = await readSheet(path)
    const { headers, body } = splitHeader(rows)
    if (body.length === 0) throw new Error('That file has column names but no lines under them.')
    if (body.length > MAX_FILE_ROWS) throw new Error('That file has more than 10,000 lines. Export only the open ones and try again.')
    const mapping = guessMapping(headers)
    const days = mapping.day === undefined ? [] : body.map((row) => row[mapping.day!] ?? '')
    const { order, unsure } = readDayOrder(days)
    const token = newId('deskfile')
    this.waiting.set(token, { file: basename(path), headers, body })
    for (const old of [...this.waiting.keys()].slice(0, -MAX_WAITING)) this.waiting.delete(old)
    return {
      token,
      file: basename(path),
      ...(sheet ? { sheet } : {}),
      headers,
      sample: body.slice(0, 4),
      total: body.length,
      kind: guessKind(path, headers),
      mapping,
      dayOrder: order,
      dayOrderUnsure: unsure
    }
  }

  async importFile(token: string, kind: DeskKind, mapping: DeskMapping, dayOrder: DayOrder): Promise<DeskImportResult & { view: DeskView }> {
    const waiting = this.waiting.get(token)
    if (!waiting) throw new Error('That file is no longer open. Choose it again.')
    if (mapping.name === undefined) throw new Error('Choose which column holds the name.')
    const result: DeskImportResult = { added: 0, updated: 0, skipped: 0, reasons: [] }
    const why = new Map<string, number>()
    const skip = (reason: string): void => {
      result.skipped += 1
      why.set(reason, (why.get(reason) ?? 0) + 1)
    }
    const cell = (row: string[], field: DeskField): string => {
      const column = mapping[field]
      return column === undefined ? '' : (row[column] ?? '').trim()
    }
    for (const row of waiting.body) {
      const name = cell(row, 'name').slice(0, 200)
      if (!name) {
        skip('no name')
        continue
      }
      const dayText = cell(row, 'day')
      const day = dayText ? readDay(dayText, dayOrder) : null
      if (dayText && !day) {
        skip(`the date "${dayText.slice(0, 20)}" could not be read`)
        continue
      }
      const amount = readAmount(cell(row, 'amount'))
      if (kind === 'money' && amount !== null && amount <= 0) {
        skip('nothing left to pay')
        continue
      }
      const numbers = Object.fromEntries(
        (['qty', 'min', 'hours'] as const).flatMap((field) => {
          const value = readAmount(cell(row, field))
          return value === null ? [] : [[field, value]]
        })
      )
      const outcome = this.put(
        {
          kind,
          name,
          ref: cell(row, 'ref').slice(0, 80),
          ...(amount === null ? {} : { amount }),
          ...(day ? { day } : {}),
          ...numbers,
          contact: cell(row, 'contact').slice(0, 200),
          note: cell(row, 'note').slice(0, 500)
        },
        'file',
        waiting.file
      )
      const closed = cell(row, 'closed')
      if (closed && (CLOSED.test(closed) || readDay(closed, dayOrder))) {
        const written = this.load().rows.findLast((entry) => entry.kind === kind && entry.name === name && (entry.ref ?? '') === cell(row, 'ref').slice(0, 80))
        if (written && !written.closedOn) written.closedOn = readDay(closed, dayOrder) ?? localDay()
      }
      result[outcome] += 1
    }
    result.reasons = [...why].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([reason, count]) => `${count} left out: ${reason}`)
    this.waiting.delete(token)
    return { ...result, view: await this.commit() }
  }
}

export const ownerDesk = new OwnerDesk()

/** The next working look at a chased line, three days on by default. */
export function restUntil(today = localDay(), days = 3): string {
  return addDays(today, days)
}
