/**
 * Plain-text terminal rendering helpers for the headless entry point.
 *
 * Everything emits ordinary characters: no color escapes, no decorative
 * headers, no glyphs. A renderer binds the output width once; the standalone
 * functions take the values they need as arguments. All of it is pure so the
 * layout can be checked without a terminal.
 */

/** Width used when a caller does not supply one. */
export const DEFAULT_WIDTH = 80

export interface RenderOptions {
  /** Column budget for tables and wrapping. Defaults to DEFAULT_WIDTH. */
  readonly width?: number
}

export interface KvEntry {
  readonly key: string
  readonly value: string
}

export interface TableColumn {
  readonly key: string
  readonly header: string
  /** Fixed column width. Omit to size from content. */
  readonly width?: number
  /** Cell alignment. Defaults to left. */
  readonly align?: 'left' | 'right'
}

export interface TableInput {
  readonly columns: readonly TableColumn[]
  readonly rows: readonly Readonly<Record<string, string>>[]
  /** Override the renderer width for this table. */
  readonly maxWidth?: number
  /** Text shown when rows are empty. Defaults to "no rows". */
  readonly emptyHint?: string
}

/** Labels used by status lines, each mapped to a short bracketed tag. */
export type StatusKind = 'ok' | 'info' | 'warn' | 'fail'

const STATUS_TAGS: Readonly<Record<StatusKind, string>> = {
  ok: '[ok]',
  info: '[info]',
  warn: '[warn]',
  fail: '[fail]'
}

const GUTTER = '  '
const ELLIPSIS = '\u2026'

/** Pad text on the right until it reaches width columns. */
export function padEnd(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length)
}

/** Shorten text to max columns, using an ellipsis when it no longer fits. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= 0) return ''
  if (max === 1) return text.slice(0, 1)
  return `${text.slice(0, max - 1)}${ELLIPSIS}`
}

/**
 * Word-wrap text at the given width, preserving explicit newlines and blank
 * lines. Words longer than the width are left intact on their own line.
 */
export function wrapText(text: string, width: number): string {
  const limit = Math.max(1, Math.floor(width))
  return text
    .split('\n')
    .map((line) => {
      if (line.trim() === '') return ''
      const words = line.split(/\s+/)
      const lines: string[] = []
      let current = ''
      for (const word of words) {
        if (current === '') {
          current = word
        } else if (current.length + 1 + word.length <= limit) {
          current += ` ${word}`
        } else {
          lines.push(current)
          current = word
        }
      }
      lines.push(current)
      return lines.join('\n')
    })
    .join('\n')
}

/** A section title followed by an underline rule of matching length. */
export function heading(title: string, level: 1 | 2 = 1): string {
  const rule = level === 1 ? '=' : '-'
  return `${title}\n${rule.repeat(title.length)}`
}

/**
 * Aligned key/value lines. Keys are padded so every value starts in the same
 * column; indent shifts the whole block to the right.
 */
export function kv(entries: readonly KvEntry[], indent = 0): string {
  if (entries.length === 0) return ''
  const keyWidth = Math.max(...entries.map((entry) => entry.key.length))
  const prefix = ' '.repeat(Math.max(0, indent))
  return entries
    .map((entry) => `${prefix}${padEnd(`${entry.key}:`, keyWidth + 1)} ${entry.value}`)
    .join('\n')
}

/**
 * Render a table with two-space gutters. Auto columns size to their content
 * and shrink proportionally when the natural width exceeds the budget; fixed
 * columns keep the width they declare.
 */
export function table(input: TableInput, width = DEFAULT_WIDTH): string {
  const { columns, rows } = input
  if (columns.length === 0) return ''

  const budget = Math.max(input.maxWidth ?? width, columns.length * 4 + 8)
  const widths = columns.map((column) => {
    if (column.width !== undefined) return Math.max(1, column.width)
    let widest = column.header.length
    for (const row of rows) {
      widest = Math.max(widest, (row[column.key] ?? '').length)
    }
    return widest
  })

  const gutterSpace = GUTTER.length * (columns.length - 1)
  const autoIndexes = columns.flatMap((column, i) => (column.width === undefined ? [i] : []))
  const fixedSpace = widths.reduce(
    (sum, value, i) => sum + (columnIsFixed(columns, i) ? value : 0),
    0
  )
  const naturalTotal = widths.reduce((sum, value) => sum + value, 0) + gutterSpace
  if (naturalTotal > budget) {
    const available = Math.max(autoIndexes.length * 4, budget - fixedSpace - gutterSpace)
    const autoTotal = autoIndexes.reduce((sum, i) => sum + widths[i], 0)
    let assigned = 0
    for (const i of autoIndexes) {
      const share = autoTotal > 0 ? Math.max(4, Math.floor((widths[i] / autoTotal) * available)) : 4
      widths[i] = share
      assigned += share
    }
    if (assigned < available && autoIndexes.length > 0) {
      const widestIndex = autoIndexes.reduce((best, i) => (widths[i] > widths[best] ? i : best), autoIndexes[0])
      widths[widestIndex] += available - assigned
    }
  }

  const header = columns
    .map((column, i) => padEnd(column.header, widths[i]))
    .join(GUTTER)
    .replace(/\s+$/, '')
  const lines = [header]

  if (rows.length === 0) {
    lines.push(input.emptyHint ?? 'no rows')
    return lines.join('\n')
  }

  for (const row of rows) {
    const cells = columns.map((column, i) => {
      const cell = clip(row[column.key] ?? '', widths[i])
      if (column.align !== 'right') return padEnd(cell, widths[i])
      return ' '.repeat(Math.max(0, widths[i] - cell.length)) + cell
    })
    lines.push(cells.join(GUTTER).replace(/\s+$/, ''))
  }
  return lines.join('\n')
}

function columnIsFixed(columns: readonly TableColumn[], index: number): boolean {
  return columns[index].width !== undefined
}

/** A single status line with an aligned bracketed tag. */
export function status(kind: StatusKind, message: string): string {
  return `${padEnd(STATUS_TAGS[kind], 6)} ${message}`
}

/** A labeled error block. Detail lines are indented beneath the title. */
export function errorBlock(title: string, details: readonly string[] = []): string {
  const lines = [`Error: ${title}`]
  for (const detail of details) lines.push(`  ${detail}`)
  return lines.join('\n')
}

/** Stable, newline-terminated JSON for callers that want machine output. */
export function renderJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** A renderer binds the output width so commands can render without repeating it. */
export interface Renderer {
  readonly width: number
  heading(title: string, level?: 1 | 2): string
  kv(entries: readonly KvEntry[], indent?: number): string
  table(input: TableInput): string
  status(kind: StatusKind, message: string): string
  errorBlock(title: string, details?: readonly string[]): string
  wrap(text: string, width?: number): string
}

export function createRenderer(options: RenderOptions = {}): Renderer {
  const width = options.width ?? DEFAULT_WIDTH
  return {
    width,
    heading: (title, level = 1) => heading(title, level),
    kv: (entries, indent = 0) => kv(entries, indent),
    table: (input) => table(input, width),
    status: (kind, message) => status(kind, message),
    errorBlock: (title, details = []) => errorBlock(title, details),
    wrap: (text, at = width) => wrapText(text, at)
  }
}
