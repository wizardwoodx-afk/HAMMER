import { promises as fs } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative } from 'node:path'
import { z } from 'zod'
import type { ToolContext } from './types'
import { defineTool, toolResultError } from './types'
import { resolveSafePath } from '../../security'
import { guard as guardOriginal, markApplied } from '../../services/snapshots'

/**
 * In-process per-format document tools.
 * Unlike the generic `create_*`/`read_document` tools in
 * `documents.ts` (Markdown in, `artifacts/` out; flat text reads), these take
 * an exact contained path and keep structure: styled paragraphs and tables
 * in .docx, typed cells and dates in .xlsx, speaker notes in .pptx, rendered
 * headings/lists from .docx, per-page ranges and metadata from .pdf, and
 * line-ending-normalized Markdown. Naming stays per-format
 * (`read_xlsx`/`write_docx`/…).
 *
 * Mode gating follows the file tools, not the artifact tools: reads are
 * offered in Chat and Cowork; writes carry the `workspace` capability, so
 * they exist in Cowork only (`documents.ts` artifact writes are Chat-safe
 * precisely because they cannot leave `artifacts/`).
 *
 * All document libraries load lazily inside `execute` — importing this
 * module (and therefore the tool registry) must stay cheap.
 */

const MAX_READ_BYTES = 50 * 1024 * 1024
const MAX_MARKDOWN_BYTES = 2_500_000
const MAX_TOTAL_CELLS = 250_000
const MAX_XLSX_OUTPUT_CHARS = 120_000
const MAX_PDF_TEXT_CHARS = 80_000
const MAX_PDF_PAGE_CHARS = 10_000
const MAX_DOCX_VIEW_CHARS = 30_000

const cellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()])
const writeCellSchema = z.union([z.string(), z.number(), z.boolean(), z.date(), z.null()])

function extensionError(path: string, extensions: readonly string[], tool: string): string | null {
  const ext = extname(path).toLowerCase().replace(/^\./, '')
  if (extensions.includes(ext)) return null
  return `${tool}: path "${path}" must end with ${extensions.map((e) => `.${e}`).join(' or ')}.`
}

/** Bounded character window with an honest truncation flag. */
function capString(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: text.slice(0, max), truncated: true }
}

/**
 * Mirrors `resolveReadableDocument` in `documents.ts`: a bare filename may
 * live under `artifacts/` (where the generic create tools put it). Both
 * forms still go through `resolveSafePath`, so containment is unchanged.
 */
async function resolveReadable(ctx: ToolContext, path: string): Promise<string> {
  try {
    return await resolveSafePath(ctx.roots, path, { mode: 'read' })
  } catch (error) {
    if (isAbsolute(path)) throw error
    try {
      return await resolveSafePath(ctx.roots, join('artifacts', path), { mode: 'read' })
    } catch {
      throw error
    }
  }
}

async function assertReadSize(target: string): Promise<string | null> {
  const stat = await fs.stat(target)
  if (!stat.isFile()) return 'Not a file. Use list_files to see what a folder contains.'
  if (stat.size > MAX_READ_BYTES) {
    return `File is ${stat.size} bytes, over the ${MAX_READ_BYTES}-byte read limit.`
  }
  return null
}

function displayPath(ctx: ToolContext, target: string): string {
  return relative(ctx.workspace, target) || target
}

/** Snapshot-guarded binary/text write, following `write_file` in `files.ts`. */
async function writeContained(
  ctx: ToolContext,
  target: string,
  bytes: Buffer | Uint8Array
): Promise<{ bytes: number; artifactId?: string; cannotUndo?: string }> {
  const trail = await guardOriginal(ctx.task.id, target, { stepId: ctx.callId })
  await fs.mkdir(dirname(target), { recursive: true })
  await fs.writeFile(target, bytes)
  await markApplied(ctx.task.id, target, ctx.callId)
  const artifact = await ctx.addArtifact(target)
  return {
    bytes: bytes.byteLength,
    ...(artifact ? { artifactId: artifact.id } : {}),
    ...(trail.guarded ? {} : { cannotUndo: trail.reason ?? 'the undo trail could not be written' })
  }
}

function writtenSuffix(result: Awaited<ReturnType<typeof writeContained>>): string {
  return `${result.artifactId ? ` (artifact ${result.artifactId})` : ''}${
    result.cannotUndo ? ` — cannot be undone: ${result.cannotUndo}` : ''
  }`
}

/** Normalize CRLF / CR to LF and ensure exactly one trailing newline. */
export function normalizeMarkdown(text: string): string {
  const unified = text.replace(/\r\n?/g, '\n')
  return `${unified.replace(/\n+$/, '')}\n`
}

/** Excel worksheet names must not carry these characters (Excel's own rule). */
const BAD_SHEET_NAME_RE = /[*?:\\/[\]]/
function sheetNameError(name: string): string | null {
  if (name.length === 0 || name.length > 31) return `Sheet name must be 1..31 characters: ${JSON.stringify(name)}`
  if (BAD_SHEET_NAME_RE.test(name)) {
    return `Sheet name ${JSON.stringify(name)} must not contain * ? : \\ / [ ]`
  }
  return null
}

/** Strict ISO-8601 shapes the spreadsheet writer accepts when `dates` is on. */
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/
function parseIsoDate(value: string): Date | null {
  if (!ISO_DATE_RE.test(value)) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function cellValueToString(value: string | number | boolean | Date | null): string {
  if (value === null) return ''
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

interface CellLike {
  value: unknown
  result?: unknown
  type?: number
}

/**
 * One .xlsx cell coerced to JSON: formula cells prefer the cached result,
 * date cells become ISO strings, rich-text/hyperlink cells become their
 * text, empties become null. Numbers and booleans keep their types.
 */
function coerceCell(cell: CellLike): string | number | boolean | null {
  const { value } = cell
  const primitiveResult = (candidate: unknown): string | number | boolean | null => {
    if (candidate instanceof Date) return candidate.toISOString()
    if (typeof candidate === 'string' || typeof candidate === 'number' || typeof candidate === 'boolean') {
      return candidate
    }
    if (candidate && typeof candidate === 'object' && 'error' in (candidate as Record<string, unknown>)) {
      return String((candidate as Record<string, unknown>).error)
    }
    return null
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date) && 'formula' in (value as Record<string, unknown>)) {
    const record = value as Record<string, unknown>
    return primitiveResult(record.result ?? cell.result) ?? String(record.formula)
  }
  if (cell.type === 6 /* ExcelJS CellType.Formula */) {
    return primitiveResult(cell.result) ?? primitiveResult(value)
  }
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (Array.isArray(record.richText)) {
      return (record.richText as Array<{ text?: unknown }>).map((run) => String(run.text ?? '')).join('')
    }
    if (typeof record.text === 'string') return record.text
    if (typeof record.hyperlink === 'string') return record.hyperlink
    if (typeof record.formula === 'string') return primitiveResult(record.result ?? cell.result) ?? record.formula
    if ('result' in record) return primitiveResult(record.result)
    if (typeof record.error === 'string') return record.error
    return null
  }
  return String(value)
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
}

/**
 * Mammoth HTML -> compact markdown-ish text: headings keep their level,
 * list items and table rows keep their structure, bold/italic/code keep
 * markers. Everything else is stripped to text.
 */
function htmlToMarkdownish(html: string, maxChars: number): { text: string; truncated: boolean } {
  const inline = (s: string): string =>
    s
      .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
      .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
      .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
  let text = inline(html)
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => `\n\n${'#'.repeat(Number(level))} ${inner.trim()}\n\n`)
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `\n- ${inner.trim()}`)
  text = text.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_m, inner: string) => {
    const cells = [...inner.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) => cell[1].trim())
    return cells.length ? `\n| ${cells.join(' | ')} |` : '\n'
  })
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|blockquote)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
  text = decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return capString(text, maxChars)
}

// ---------------------------------------------------------------------------
// Reads (Chat + Cowork — `resolveSafePath` over the granted roots, like
// `read_file`/`read_document`)
// ---------------------------------------------------------------------------

export const readXlsxTool = defineTool({
  name: 'read_xlsx',
  title: 'Read Excel workbook (structured)',
  description:
    'Read a .xlsx workbook as structured JSON: every sheet as dense typed rows (numbers stay numbers, booleans stay booleans, dates become ISO strings, formula cells give their cached result, empty cells are null) plus sheet row/column counts. Use when exact cell values matter; read_document gives a flat text view instead. Output is bounded; sheets past the row bound come back flagged truncated.',
  schema: z.object({
    path: z.string().min(1).max(512).describe('File path, relative to workspace or absolute in granted folder. Must end in .xlsx.'),
    maxRows: z.number().int().min(1).max(10_000).optional().describe('Row bound per sheet (default 2000).')
  }),
  sideEffect: 'read',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['xlsx'], 'read_xlsx')
      if (extError) return { content: extError, isError: true }
      const target = await resolveReadable(ctx, args.path)
      const sizeError = await assertReadSize(target)
      if (sizeError) return { content: sizeError, isError: true }
      const maxRows = args.maxRows ?? 2000

      const ExcelJS = (await import('exceljs')).default
      const buffer = await fs.readFile(target)
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])

      let totalCells = 0
      let estimatedChars = 0
      let outputTruncated = false
      const sheets: Array<{
        name: string
        rowCount: number
        columnCount: number
        rows: Array<Array<string | number | boolean | null>>
        truncated: boolean
      }> = []
      for (const ws of workbook.worksheets) {
        const includeRows = Math.min(ws.rowCount, maxRows)
        const rows: Array<Array<string | number | boolean | null>> = []
        let sheetTruncated = ws.rowCount > includeRows
        for (let r = 1; r <= includeRows; r++) {
          if (outputTruncated) break
          const row = ws.getRow(r)
          const out: Array<string | number | boolean | null> = []
          for (let c = 1; c <= ws.columnCount; c++) {
            const cell = row.getCell(c)
            out.push(coerceCell(cell))
          }
          totalCells += out.length
          if (totalCells > MAX_TOTAL_CELLS) {
            return {
              content: `read_xlsx: workbook exceeds the ${MAX_TOTAL_CELLS}-cell read bound. Read a smaller range or sheet.`,
              isError: true
            }
          }
          estimatedChars += JSON.stringify(out).length + 1
          if (estimatedChars > MAX_XLSX_OUTPUT_CHARS) {
            sheetTruncated = true
            outputTruncated = true
            break
          }
          rows.push(out)
        }
        sheets.push({
          name: ws.name,
          rowCount: ws.rowCount,
          columnCount: ws.columnCount,
          rows,
          truncated: sheetTruncated
        })
        if (outputTruncated) break
      }

      const payload = { path: displayPath(ctx, target), bytes: buffer.byteLength, sheets, truncated: outputTruncated }
      const header =
        `Workbook: ${payload.path} (${buffer.byteLength} bytes, ${sheets.length} sheet(s), ` +
        `${sheets.reduce((sum, s) => sum + s.rows.length, 0)} rows returned${outputTruncated ? ', output truncated at the size cap — narrow with maxRows' : ''})`
      return { content: `${header}\n\n${JSON.stringify(payload)}` }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Read workbook ${args.path}`
})

export const readDocxTool = defineTool({
  name: 'read_docx',
  title: 'Read Word document (structured)',
  description:
    'Read a .docx two ways: the raw extracted text, plus a rendered reading where headings, lists, bold/italic/code and tables survive as markdown-ish structure. Use when document structure matters; read_document returns raw text only. Both views are size-capped and say when they were truncated.',
  schema: z.object({
    path: z.string().min(1).max(512).describe('File path, relative to workspace or absolute in granted folder. Must end in .docx.')
  }),
  sideEffect: 'read',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['docx'], 'read_docx')
      if (extError) return { content: extError, isError: true }
      const target = await resolveReadable(ctx, args.path)
      const sizeError = await assertReadSize(target)
      if (sizeError) return { content: sizeError, isError: true }

      const buffer = await fs.readFile(target)
      const mammoth = await import('mammoth')
      const raw = await mammoth.extractRawText({ buffer })
      const html = await mammoth.convertToHtml({ buffer })
      const rawCapped = capString(raw.value.trim(), MAX_DOCX_VIEW_CHARS)
      const rendered = htmlToMarkdownish(html.value, MAX_DOCX_VIEW_CHARS)

      const text = [
        `# ${displayPath(ctx, target)} — raw text`,
        rawCapped.text || '(empty document)',
        '',
        `# ${displayPath(ctx, target)} — rendered text`,
        rendered.text || '(empty document)',
        '',
        `(${buffer.byteLength} bytes; raw ${raw.value.length} chars${rawCapped.truncated ? `, shown ${MAX_DOCX_VIEW_CHARS}` : ''}; rendered from ${html.value.length} html chars${rendered.truncated ? `, shown ${MAX_DOCX_VIEW_CHARS}` : ''})`
      ].join('\n')
      return { content: text }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Read document ${args.path}`
})

export const readPdfTool = defineTool({
  name: 'read_pdf',
  title: 'Read PDF (per page)',
  description:
    'Extract text from a .pdf page by page, with the total page count and an optional inclusive first/last page range (1-based) for reading long PDFs in windows. Each page and the whole result are size-capped and say when truncated. For a flat line-numbered view of the whole file, read_document also works.',
  schema: z.object({
    path: z.string().min(1).max(512).describe('File path, relative to workspace or absolute in granted folder. Must end in .pdf.'),
    first: z.number().int().min(1).max(10_000).optional().describe('First page to extract (1-based, inclusive; default 1).'),
    last: z.number().int().min(1).max(10_000).optional().describe('Last page to extract (inclusive; default: end of document).')
  }),
  sideEffect: 'read',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['pdf'], 'read_pdf')
      if (extError) return { content: extError, isError: true }
      if (args.first !== undefined && (!Number.isInteger(args.first) || args.first < 1)) {
        return { content: 'read_pdf: first must be a positive 1-based page number.', isError: true }
      }
      if (args.last !== undefined && (!Number.isInteger(args.last) || args.last < 1)) {
        return { content: 'read_pdf: last must be a positive 1-based page number.', isError: true }
      }
      if (args.first !== undefined && args.last !== undefined && args.first > args.last) {
        return { content: 'read_pdf: first page must be ≤ last page.', isError: true }
      }
      const target = await resolveReadable(ctx, args.path)
      const sizeError = await assertReadSize(target)
      if (sizeError) return { content: sizeError, isError: true }

      const buffer = await fs.readFile(target)
      // pdfjs transfers the buffer into its worker; hand it a copy.
      const data = new Uint8Array(buffer)
      const { PDFParse } = await import('pdf-parse')
      const parser = new PDFParse({ data })
      try {
        let params: { partial: number[] } | undefined
        if (args.first !== undefined || args.last !== undefined) {
          const first = args.first ?? 1
          const last = args.last ?? (await parser.getInfo()).total
          if (first > last) {
            return { content: `read_pdf: first page ${first} is past the last page ${last}.`, isError: true }
          }
          params = { partial: Array.from({ length: last - first + 1 }, (_v, i) => first + i) }
        }
        const result = await parser.getText(params)
        const pages = result.pages.map((page) => {
          const capped = capString(page.text, MAX_PDF_PAGE_CHARS)
          return { num: page.num, text: capped.text, truncated: capped.truncated }
        })
        let text = pages.map((page) => `--- page ${page.num} of ${result.total} ---\n${page.text}`).join('\n\n')
        const cappedTotal = capString(text, MAX_PDF_TEXT_CHARS)
        text = cappedTotal.text
        const truncated = cappedTotal.truncated || pages.some((page) => page.truncated)
        const pageList = pages.map((page) => page.num).join(', ') || '(no pages in range)'
        const header =
          `PDF: ${displayPath(ctx, target)} (pages ${pageList} of ${result.total}, ${buffer.byteLength} bytes, ` +
          `${result.text.length} extracted chars${truncated ? `, shown capped at ${MAX_PDF_TEXT_CHARS} chars — narrow with first/last` : ''})`
        return { content: `${header}\n\n${text}` }
      } finally {
        await parser.destroy().catch(() => undefined)
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Read PDF ${args.path}`
})

export const pdfInfoTool = defineTool({
  name: 'pdf_info',
  title: 'Inspect PDF metadata',
  description:
    'Inspect a .pdf without extracting text: total page count plus the Info dictionary fields present (title, author, subject, keywords, creator, producer, creation/modification dates). read_pdf/read_document extract the text; this answers "what is this file and how long is it".',
  schema: z.object({
    path: z.string().min(1).max(512).describe('File path, relative to workspace or absolute in granted folder. Must end in .pdf.')
  }),
  sideEffect: 'read',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['pdf'], 'pdf_info')
      if (extError) return { content: extError, isError: true }
      const target = await resolveReadable(ctx, args.path)
      const sizeError = await assertReadSize(target)
      if (sizeError) return { content: sizeError, isError: true }

      const buffer = await fs.readFile(target)
      const data = new Uint8Array(buffer)
      const { PDFParse } = await import('pdf-parse')
      const parser = new PDFParse({ data })
      try {
        const info = await parser.getInfo()
        const dict = (info.info ?? {}) as Record<string, unknown>
        const pick = (key: string): string | null => {
          const value = dict[key]
          if (value === null || value === undefined) return null
          return value instanceof Date ? value.toISOString() : String(value)
        }
        const rows = {
          path: displayPath(ctx, target),
          bytes: buffer.byteLength,
          pages: info.total,
          title: pick('Title'),
          author: pick('Author'),
          subject: pick('Subject'),
          keywords: pick('Keywords'),
          creator: pick('Creator'),
          producer: pick('Producer'),
          creationDate: pick('CreationDate'),
          modDate: pick('ModDate')
        }
        const present = [
          rows.title !== null ? `title "${rows.title}"` : null,
          rows.author !== null ? `author "${rows.author}"` : null,
          rows.producer !== null ? `producer "${rows.producer}"` : null
        ].filter((part): part is string => part !== null)
        const header = `PDF: ${rows.path} (${rows.pages} page(s)${present.length ? `, ${present.join(', ')}` : ''})`
        return { content: `${header}\n\n${JSON.stringify(rows, null, 2)}` }
      } finally {
        await parser.destroy().catch(() => undefined)
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Inspect PDF ${args.path}`
})

// ---------------------------------------------------------------------------
// Writes (Cowork only — `workspace` capability, exact contained path)
// ---------------------------------------------------------------------------

const PARAGRAPH_STYLES = [
  'title',
  'heading1',
  'heading2',
  'heading3',
  'heading4',
  'heading5',
  'heading6',
  'normal'
] as const

export const writeDocxTool = defineTool({
  name: 'write_docx',
  title: 'Write Word document (structured)',
  description:
    'Write a real .docx at an exact path inside a granted folder (parents created): a title stored as the core property, ordered paragraphs with styles (title, heading1..heading6, normal), and optional real grid tables appended after the paragraphs. For a Markdown report with a styled preview under artifacts/, create_document is the richer house writer.',
  schema: z.object({
    path: z.string().min(1).max(512).describe('Target .docx path, relative to workspace or absolute in granted folder.'),
    title: z.string().min(1).max(500).describe('Document title (core property).'),
    paragraphs: z
      .array(
        z.object({
          text: z.string().max(20_000).describe('Paragraph text (empty string makes an empty paragraph).'),
          style: z.enum(PARAGRAPH_STYLES).optional().describe('Paragraph style: title, heading1..heading6, or normal (default).')
        })
      )
      .min(1)
      .max(2_000)
      .describe('Body paragraphs, in order.'),
    tables: z
      .array(
        z.object({
          rows: z
            .array(z.array(cellSchema).max(100))
            .min(1)
            .max(500)
            .describe('Table rows of cell values (first row renders bold like a header).')
        })
      )
      .max(50)
      .optional()
      .describe('Optional tables appended after the paragraphs.')
  }),
  sideEffect: 'write',
  requiresCapability: 'workspace',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['docx'], 'write_docx')
      if (extError) return { content: extError, isError: true }
      const target = await resolveSafePath(ctx.roots, args.path, { mode: 'write' })

      const docx = await import('docx')
      const { Document, Packer, Paragraph, HeadingLevel, TextRun, Table, TableRow, TableCell, WidthType } = docx
      type Heading = (typeof HeadingLevel)[keyof typeof HeadingLevel]
      const styleToHeading = (style: (typeof PARAGRAPH_STYLES)[number]): Heading | undefined => {
        switch (style) {
          case 'title':
            return HeadingLevel.TITLE
          case 'heading1':
            return HeadingLevel.HEADING_1
          case 'heading2':
            return HeadingLevel.HEADING_2
          case 'heading3':
            return HeadingLevel.HEADING_3
          case 'heading4':
            return HeadingLevel.HEADING_4
          case 'heading5':
            return HeadingLevel.HEADING_5
          case 'heading6':
            return HeadingLevel.HEADING_6
          default:
            return undefined
        }
      }

      const children: InstanceType<typeof Paragraph>[] = []
      for (const para of args.paragraphs) {
        const heading = styleToHeading(para.style ?? 'normal')
        children.push(
          new Paragraph({
            ...(heading !== undefined ? { heading } : {}),
            ...(para.text.length === 0 ? {} : { children: [new TextRun({ text: para.text })] })
          })
        )
      }
      const tables = (args.tables ?? []).map((table) => {
        const rows = table.rows.map(
          (row, rowIndex) =>
            new TableRow({
              children: row.map(
                (cell) =>
                  new TableCell({
                    children: [
                      new Paragraph({
                        children: [new TextRun({ text: String(cell ?? ''), bold: rowIndex === 0 })]
                      })
                    ]
                  })
              )
            })
        )
        return new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } })
      })

      const document = new Document({
        title: args.title,
        creator: 'SelfImpulse',
        sections: [{ children: [...children, ...tables] }]
      })
      const buffer = await Packer.toBuffer(document)
      const written = await writeContained(ctx, target, buffer)
      return {
        content:
          `Wrote Word document ${displayPath(ctx, target)} (${written.bytes} bytes, ${args.paragraphs.length} paragraph(s), ` +
          `${(args.tables ?? []).length} table(s))${writtenSuffix(written)}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Write document ${args.path}`
})

export const writeXlsxTool = defineTool({
  name: 'write_xlsx',
  title: 'Write Excel workbook (typed)',
  description:
    'Write a real .xlsx at an exact path inside a granted folder (parents created): sheets with typed cells (numbers numeric, booleans boolean, null empty), an optional styled header row, column autosizing, and — with dates:true — strict ISO-8601 strings turned into real date cells. Sheet names are validated like Excel (1..31 chars, no * ? : \\ / [ ], no duplicates) instead of being silently truncated. For the styled artifacts/ writer with previews, create_spreadsheet also works.',
  schema: z.object({
    path: z.string().min(1).max(512).describe('Target .xlsx path, relative to workspace or absolute in granted folder.'),
    sheets: z
      .array(
        z.object({
          name: z.string().min(1).max(31).describe('Worksheet name (1..31 chars, no * ? : \\ / [ ]).'),
          rows: z
            .array(z.array(writeCellSchema).max(256))
            .min(1)
            .max(10_000)
            .describe('Rows of cell values; the first row styles as a header when enabled.'),
          headerRow: z.boolean().optional().describe('Style the first row bold on a light fill (default true; needs ≥ 2 rows).'),
          dates: z.boolean().optional().describe('Turn strict ISO-8601 strings into real date cells (default false).')
        })
      )
      .min(1)
      .max(64)
      .describe('One entry per worksheet, written in order.')
  }),
  sideEffect: 'write',
  requiresCapability: 'workspace',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['xlsx'], 'write_xlsx')
      if (extError) return { content: extError, isError: true }
      const seen = new Set<string>()
      for (const sheet of args.sheets) {
        const nameError = sheetNameError(sheet.name)
        if (nameError) return { content: `write_xlsx: ${nameError}`, isError: true }
        const key = sheet.name.toLowerCase()
        if (seen.has(key)) return { content: `write_xlsx: duplicate sheet name ${JSON.stringify(sheet.name)}`, isError: true }
        seen.add(key)
      }
      const target = await resolveSafePath(ctx.roots, args.path, { mode: 'write' })

      const ExcelJS = (await import('exceljs')).default
      const workbook = new ExcelJS.Workbook()
      workbook.creator = 'SelfImpulse'
      workbook.created = new Date()

      for (const sheet of args.sheets) {
        const ws = workbook.addWorksheet(sheet.name)
        const header = (sheet.headerRow ?? true) && sheet.rows.length >= 2
        const columnCount = sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)
        sheet.rows.forEach((row, rowIndex) => {
          const excelRow = ws.getRow(rowIndex + 1)
          row.forEach((value, colIndex) => {
            const cell = excelRow.getCell(colIndex + 1)
            if (value === null) cell.value = null
            else if (value instanceof Date) cell.value = value
            else if (sheet.dates && typeof value === 'string') cell.value = parseIsoDate(value) ?? value
            else cell.value = value
          })
          if (header && rowIndex === 0) {
            excelRow.font = { bold: true }
            for (let c = 0; c < columnCount; c++) {
              const cell = excelRow.getCell(c + 1)
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
              cell.border = { bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } } }
            }
          }
        })
        for (let c = 0; c < columnCount; c++) {
          let longest = 0
          for (const row of sheet.rows) {
            const value = row[c]
            if (value === null || value === undefined) continue
            longest = Math.max(longest, cellValueToString(value).length)
          }
          ws.getColumn(c + 1).width = Math.min(60, Math.max(8, longest + 2))
        }
      }

      const buffer = Buffer.from((await workbook.xlsx.writeBuffer()) as unknown as Uint8Array)
      const written = await writeContained(ctx, target, buffer)
      const cells = args.sheets.reduce((sum, sheet) => sum + sheet.rows.reduce((s, r) => s + r.length, 0), 0)
      return {
        content:
          `Wrote spreadsheet ${displayPath(ctx, target)} (${written.bytes} bytes, ${args.sheets.length} sheet(s), ${cells} cells)` +
          writtenSuffix(written)
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Write spreadsheet ${args.path}`
})

export const writePptxTool = defineTool({
  name: 'write_pptx',
  title: 'Write presentation (with notes)',
  description:
    'Write a real .pptx at an exact path inside a granted folder (parents created): each slide is a title + bullet lines on a 16:9 layout, with optional speaker notes stored on the notes slide. Unlike create_presentation this adds no automatic title slide and supports speaker notes. For the styled artifacts/ deck with a title slide, create_presentation also works.',
  schema: z.object({
    path: z.string().min(1).max(512).describe('Target .pptx path, relative to workspace or absolute in granted folder.'),
    title: z.string().min(1).max(500).describe('Presentation title (metadata).'),
    slides: z
      .array(
        z.object({
          title: z.string().min(1).max(300).describe('Slide title text.'),
          bullets: z.array(z.string().min(1).max(1_000)).max(20).optional().describe('Bullet lines on the slide.'),
          notes: z.string().max(4_000).optional().describe('Speaker notes for the slide.')
        })
      )
      .min(1)
      .max(100)
      .describe('Slides in order.')
  }),
  sideEffect: 'write',
  requiresCapability: 'workspace',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['pptx'], 'write_pptx')
      if (extError) return { content: extError, isError: true }
      const target = await resolveSafePath(ctx.roots, args.path, { mode: 'write' })

      const PptxGenJS = (await import('pptxgenjs')).default
      const pptx = new PptxGenJS()
      pptx.layout = 'LAYOUT_16x9'
      pptx.author = 'SelfImpulse'
      pptx.company = 'SelfImpulse'
      pptx.title = args.title

      for (const slide of args.slides) {
        const s = pptx.addSlide()
        s.addText(slide.title, { x: 0.5, y: 0.4, w: 9.0, h: 0.9, fontSize: 28, bold: true, fontFace: 'Arial' })
        if (slide.bullets?.length) {
          s.addText(
            slide.bullets.map((text) => ({ text, options: { bullet: true, breakLine: true } })),
            { x: 0.9, y: 1.6, w: 8.2, h: 3.5, fontSize: 18, fontFace: 'Arial' }
          )
        }
        if (slide.notes) s.addNotes(slide.notes)
      }

      const output: unknown = await pptx.write({ outputType: 'nodebuffer' })
      if (typeof output === 'string' || !(output instanceof Uint8Array)) {
        return { content: 'write_pptx: pptxgenjs produced an unexpected output type.', isError: true }
      }
      const written = await writeContained(ctx, target, new Uint8Array(output))
      return {
        content:
          `Wrote presentation ${displayPath(ctx, target)} (${written.bytes} bytes, ${args.slides.length} slide(s), ` +
          `${args.slides.filter((s) => s.notes).length} with notes)${writtenSuffix(written)}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Write presentation ${args.path}`
})

export const writeMarkdownTool = defineTool({
  name: 'write_markdown',
  title: 'Write Markdown file',
  description:
    'Write a Markdown file at an exact path inside a granted folder (parents created), with CRLF/CR normalized to LF and exactly one final newline guaranteed. write_file can write the same path without that normalization contract; this tool is for .md/.markdown deliverables that should obey it.',
  schema: z.object({
    path: z.string().min(1).max(512).describe('Target .md/.markdown path, relative to workspace or absolute in granted folder.'),
    markdown: z.string().min(1).max(MAX_MARKDOWN_BYTES).describe('Markdown content; line endings and the final newline are normalized.')
  }),
  sideEffect: 'write',
  requiresCapability: 'workspace',
  execute: async (args, ctx) => {
    try {
      const extError = extensionError(args.path, ['md', 'markdown'], 'write_markdown')
      if (extError) return { content: extError, isError: true }
      if (Buffer.byteLength(args.markdown, 'utf8') > MAX_MARKDOWN_BYTES) {
        return { content: `Content exceeds the ${MAX_MARKDOWN_BYTES}-byte write limit.`, isError: true }
      }
      const target = await resolveSafePath(ctx.roots, args.path, { mode: 'write' })
      const normalized = normalizeMarkdown(args.markdown)
      const changed = normalized !== args.markdown
      const written = await writeContained(ctx, target, Buffer.from(normalized, 'utf8'))
      const lines = normalized.split('\n').length - 1
      return {
        content:
          `Wrote Markdown ${displayPath(ctx, target)} (${written.bytes} bytes, ${lines} lines${changed ? ', line endings normalized' : ''})` +
          writtenSuffix(written)
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Write Markdown ${args.path}`
})

/** Read-side docs tools: offered in Chat and Cowork. */
export const docsReadTools = [readXlsxTool, readDocxTool, readPdfTool, pdfInfoTool]

/** Write-side docs tools: Cowork only (workspace capability + path writes). */
export const docsWriteTools = [writeDocxTool, writeXlsxTool, writePptxTool, writeMarkdownTool]

export const docsTools = [...docsReadTools, ...docsWriteTools]
