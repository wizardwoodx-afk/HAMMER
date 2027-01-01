import { z } from 'zod'
import { defineTool, toolResultError } from '../../../agent/tools/types'

const MAX_CELLS = 10_000
const MAX_CELL_WIDTH = 240

export type TableAlign = 'left' | 'center' | 'right'

export interface MarkdownTableInput {
  readonly header: readonly unknown[] | null
  readonly rows: readonly (readonly unknown[])[]
  readonly align: TableAlign
}

export function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

function sanitizeCell(raw: string): string {
  return raw.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function clampCell(text: string): string {
  if (text.length <= MAX_CELL_WIDTH) return text
  const keep = Math.floor((MAX_CELL_WIDTH - 1) / 2)
  return `${text.slice(0, keep)}…${text.slice(text.length - keep)}`
}

function pad(text: string, width: number, align: TableAlign): string {
  const padWidth = Math.max(0, width - text.length)
  if (align === 'right') return ' '.repeat(padWidth) + text
  if (align === 'center') {
    const left = Math.floor(padWidth / 2)
    return ' '.repeat(left) + text + ' '.repeat(padWidth - left)
  }
  return text + ' '.repeat(padWidth)
}

export function renderMarkdownTable(input: MarkdownTableInput): string {
  const { header, rows, align } = input
  const columnCount = header !== null ? header.length : Math.max(0, ...rows.map((r) => r.length), 0)
  if (columnCount === 0) return ''

  const headerCells = header !== null
    ? header.map((h) => clampCell(sanitizeCell(cellText(h))))
    : []
  const bodyCells = rows.map((row) => {
    const out: string[] = []
    for (let c = 0; c < columnCount; c++) {
      let text = clampCell(sanitizeCell(cellText(row[c])))
      if (c === columnCount - 1 && row.length > columnCount) {
        const overflow = row.slice(columnCount).map((v) => sanitizeCell(cellText(v))).join(' | ')
        if (overflow.length > 0) text = clampCell(text.length > 0 ? `${text} | ${overflow}` : overflow)
      }
      out.push(text)
    }
    return out
  })

  const widths: number[] = []
  for (let c = 0; c < columnCount; c++) {
    let w = headerCells[c]?.length ?? 0
    for (const row of bodyCells) w = Math.max(w, row[c]?.length ?? 0)
    widths.push(w)
  }

  const separator = widths
    .map((w) => {
      const dashes = '-'.repeat(Math.max(1, w))
      if (align === 'center') return `:${dashes}:`
      if (align === 'right') return `${dashes}:`
      return `:${dashes}`
    })
    .join(' | ')

  const lines: string[] = []
  if (header !== null) {
    lines.push(`| ${headerCells.map((h, c) => pad(h, widths[c] as number, align)).join(' | ')} |`)
    lines.push(`| ${separator} |`)
  }
  for (const row of bodyCells) {
    lines.push(`| ${row.map((cell, c) => pad(cell, widths[c] as number, align)).join(' | ')} |`)
  }
  return lines.join('\n')
}

function coerceRows(raw: unknown): readonly (readonly unknown[])[] {
  if (!Array.isArray(raw)) throw new Error('rows must be an array of arrays')
  let cells = 0
  for (const row of raw) {
    if (!Array.isArray(row)) throw new Error('rows must be an array of arrays')
    cells += row.length
    if (cells > MAX_CELLS) throw new Error(`rows exceed the ${MAX_CELLS} cell cap`)
  }
  return raw as readonly (readonly unknown[])[]
}

function coerceHeader(raw: unknown): readonly unknown[] | null {
  if (raw === undefined || raw === null) return null
  if (!Array.isArray(raw)) throw new Error('header must be an array of scalars')
  for (const value of raw) {
    if (value !== null && typeof value === 'object') throw new Error('header must be an array of scalars')
  }
  return raw
}

export function markdownTable(args: {
  readonly rows: readonly (readonly unknown[])[]
  readonly header?: readonly unknown[] | null
  readonly align?: TableAlign
}): string {
  const align = args.align ?? 'left'
  return renderMarkdownTable({
    header: args.header ?? null,
    rows: args.rows,
    align
  })
}

export const markdownTableTool = defineTool({
  name: 'utility_markdown_table',
  title: 'Markdown table',
  description:
    'Render rows as a GitHub-flavored markdown table with computed column widths, escaped pipes, <br> for ' +
    'embedded newlines, and alignment markers in the separator row.',
  schema: z.object({
    rows: z.array(z.array(z.unknown())).describe('Body rows; each inner array is one row of scalar cells.'),
    header: z.array(z.unknown()).optional().describe('Optional column names.'),
    align: z.enum(['left', 'center', 'right']).optional().describe('Alignment applied to every column. Defaults to left.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const text = markdownTable({
        rows: coerceRows(args.rows),
        header: coerceHeader(args.header),
        align: args.align
      })
      return { content: text === '' ? '(empty table — no header and no rows)' : text }
    } catch (error) {
      return toolResultError(error)
    }
  }
})
