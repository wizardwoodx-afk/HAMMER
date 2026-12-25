import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ExcelJS from 'exceljs'

vi.mock('../paths', () => ({ getPaths: () => ({ root: '/unused' }) }))

import { readBrief, type DeskRow } from '@shared/desk'
import { OwnerDesk, guessKind, guessMapping, parseDelimited, readAmount, readDay, readDayOrder } from './ownerDesk'

let root: string
let desk: OwnerDesk
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'desk-'))
  desk = new OwnerDesk(() => root)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const file = (name: string, text: string): string => {
  const path = join(root, name)
  writeFileSync(path, text)
  return path
}

describe('reading a business export', () => {
  it('reads amounts the way they are written around the world', () => {
    expect(readAmount('1,20,500.00')).toBe(120500)
    expect(readAmount('$12,400')).toBe(12400)
    expect(readAmount('1.234,56 €')).toBe(1234.56)
    expect(readAmount('(500)')).toBe(-500)
    expect(readAmount('₹ 4 200')).toBe(4200)
    expect(readAmount('1,234')).toBe(1234)
    expect(readAmount('0,5')).toBe(0.5)
    expect(readAmount('n/a')).toBeNull()
  })

  it('reads days, and says when the order of day and month is a guess', () => {
    expect(readDay('03/04/2026', 'dmy')).toBe('2026-04-03')
    expect(readDay('03/04/2026', 'mdy')).toBe('2026-03-04')
    expect(readDay('5-Jan-26', 'dmy')).toBe('2026-01-05')
    expect(readDay('Dec 24, 2026', 'mdy')).toBe('2026-12-24')
    expect(readDay('31/02/2026', 'dmy')).toBeNull()
    expect(readDayOrder(['03/04/2026', '25/04/2026'])).toEqual({ order: 'dmy', unsure: false })
    expect(readDayOrder(['03/04/2026', '04/25/2026'])).toEqual({ order: 'mdy', unsure: false })
    expect(readDayOrder(['03/04/2026']).unsure).toBe(true)
    expect(readDayOrder(['2026-04-03']).unsure).toBe(false)
  })

  it('keeps quoted separators and line breaks inside a cell', () => {
    expect(parseDelimited('a;b\n"x;1";"two\nlines ""q"""\n')).toEqual([['a', 'b'], ['x;1', 'two\nlines "q"']])
  })

  it('works out what the columns and the list are', () => {
    const headers = ['Invoice No', 'Invoice Date', 'Due Date', 'Customer Name', 'Total Amount', 'Balance Due']
    const mapping = guessMapping(headers)
    expect(mapping).toMatchObject({ ref: 0, day: 2, name: 3, amount: 5 })
    expect(guessKind('AR aging.csv', headers)).toBe('money')
    expect(guessKind('stock.xlsx', ['Item', 'On hand', 'Reorder level'])).toBe('stock')
  })

  it('brings a file in, skips what it cannot read and says why, and updates on the second pass', async () => {
    const path = file(
      'receivables.csv',
      'Acme Castings - open invoices\nInvoice No,Customer,Due Date,Balance Due,Status\nA-1,Borg,25/11/2026,"1,200.00",Open\nA-2,Borg,13/12/2026,300,Paid\nA-3,Cole,soon,10,Open\nA-4,Dunn,13/12/2026,0,Open\nTotal,,,1510,\n'
    )
    const seen = await desk.preview(path)
    expect(seen).toMatchObject({ kind: 'money', total: 4, dayOrder: 'dmy', dayOrderUnsure: false })
    expect(desk.view().rows).toHaveLength(0)
    const first = await desk.importFile(seen.token, seen.kind, seen.mapping, seen.dayOrder)
    expect(first).toMatchObject({ added: 2, updated: 0, skipped: 2 })
    expect(first.reasons.join()).toContain('could not be read')
    expect(first.view.rows.find((row) => row.ref === 'A-2')?.closedOn).toBeTruthy()
    const again = await desk.preview(path)
    expect(await desk.importFile(again.token, again.kind, again.mapping, again.dayOrder)).toMatchObject({ added: 0, updated: 2 })
    await expect(desk.importFile(seen.token, seen.kind, seen.mapping, seen.dayOrder)).rejects.toThrow('no longer open')
  })

  it('reads an Excel workbook, dates and all', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Orders')
    sheet.addRow(['Customer', 'Order No', 'Delivery Date', 'Order Value'])
    sheet.addRow(['Hale Pumps', 'SO-9', new Date('2026-12-30T00:00:00Z'), 5400])
    const path = join(root, 'orders.xlsx')
    await book.xlsx.writeFile(path)
    const seen = await desk.preview(path)
    const { view } = await desk.importFile(seen.token, seen.kind, seen.mapping, seen.dayOrder)
    expect(view.rows[0]).toMatchObject({ kind: 'order', name: 'Hale Pumps', ref: 'SO-9', day: '2026-12-30', amount: 5400, source: 'orders.xlsx' })
  })
})

describe('the desk on disk', () => {
  it('survives a restart and keeps an unreadable file instead of replacing it', async () => {
    await desk.save({ kind: 'order', name: 'Hale', day: '2026-12-30' })
    expect(new OwnerDesk(() => root).view().rows[0]?.name).toBe('Hale')
    writeFileSync(join(root, 'desk.json'), '{broken')
    expect(() => new OwnerDesk(() => root).view()).toThrow('kept as desk.json.unreadable')
    expect(readdirSync(root).some((name) => name.includes('unreadable'))).toBe(true)
  })

  it('clears a field a person emptied', async () => {
    const { rows } = await desk.save({ kind: 'money', name: 'Borg', note: 'call Ann', day: '2026-12-01' })
    const next = await desk.save({ id: rows[0]!.id, kind: 'money', name: 'Borg', clear: ['note'] })
    expect(next.rows[0]?.note).toBeUndefined()
    expect(next.rows[0]?.day).toBe('2026-12-01')
  })
})

describe('the brief', () => {
  const row = (input: Partial<DeskRow> & Pick<DeskRow, 'kind' | 'name'>, index: number): DeskRow => ({ id: `r${index}`, createdAt: '', updatedAt: '', ...input })
  const read = (rows: Array<Partial<DeskRow> & Pick<DeskRow, 'kind' | 'name'>>): ReturnType<typeof readBrief> =>
    readBrief({ rows: rows.map(row), settings: { currency: 'USD', quietDays: 7 } }, '2026-12-24')

  it('sorts unpaid money by how late it is and makes one line per customer', () => {
    const brief = read([
      { kind: 'money', name: 'Borg', amount: 100, day: '2026-12-20' },
      { kind: 'money', name: 'borg ', amount: 200, day: '2026-11-10' },
      { kind: 'money', name: 'Cole', amount: 50, day: '2027-01-05' },
      { kind: 'money', name: 'Dunn', amount: 900, day: '2026-09-01', closedOn: '2026-12-01' }
    ])
    expect(brief.owed).toMatchObject({ total: 350, notDue: 50, d30: 100, d60: 200, older: 0, late: 300, count: 3 })
    expect(brief.lines).toHaveLength(1)
    expect(brief.lines[0]).toMatchObject({ amount: 300, detail: '2 invoices, oldest 44 days late' })
  })

  it('makes one line for a machine that stopped twice', () => {
    const brief = read([
      { kind: 'machine', name: 'Lathe 2', hours: 2, day: '2026-12-20' },
      { kind: 'machine', name: 'lathe 2', hours: 6.5, day: '2026-12-23', note: 'Coolant pump' }
    ])
    expect(brief.lines).toHaveLength(1)
    expect(brief.lines[0]!.rows).toHaveLength(2)
    expect(brief.lines[0]!.detail).toBe('Coolant pump, 8.5 hours lost over 2 stops')
    expect(brief.machines.stopped).toBe(1)
  })

  it('counts a stoppage in its week even after the machine is fixed', () => {
    const brief = read([
      { kind: 'machine', name: 'Press 2', hours: 3, day: '2026-12-22', closedOn: '2026-12-22' },
      { kind: 'machine', name: 'Press 2', hours: 5, day: '2026-12-15', closedOn: '2026-12-15' },
      { kind: 'machine', name: 'Lathe', hours: 1, day: '2026-12-24' }
    ])
    expect(brief.machines).toEqual({ hours: 4, before: 5, worst: 'Press 2', stopped: 1 })
  })

  it('rests a line that was followed up until its day comes', () => {
    const late = { kind: 'order' as const, name: 'Hale', day: '2026-12-20' }
    const chase = { count: 1, lastAt: '2026-12-23T08:00:00Z' }
    expect(read([{ ...late, chase: { ...chase, nextOn: '2026-12-26' } }]).lines).toHaveLength(0)
    expect(read([{ ...late, chase: { ...chase, nextOn: '2026-12-24' } }]).lines).toHaveLength(1)
    expect(read([{ ...late, chase: { ...chase, nextOn: '2026-12-26' } }]).orders.late).toBe(1)
  })
})
