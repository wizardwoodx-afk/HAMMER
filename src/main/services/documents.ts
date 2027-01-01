import { promises as fs } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { BrowserWindow } from 'electron'
import * as docx from 'docx'
import ExcelJS from 'exceljs'
import PptxGenJS from 'pptxgenjs'
import type { ArtifactKind } from '@shared/types'
import { classifyPath, mimeForPath as mimeFromKindTable } from './fileKinds'
import { resolveSafePath } from '../security'
import { secureWebPreferences } from '../antitamper/electron/webPreferences'

export interface DocSpec {
  filename: string
  title?: string
  markdown: string
}

export interface SheetSpec {
  filename: string
  title?: string
  sheets: Array<{ name: string; rows: Array<Array<string | number | boolean | null>> }>
}

export interface SlideSpec {
  filename: string
  title?: string
  subtitle?: string
  slides: Array<{ title: string; bullets?: string[] }>
}

export interface GeneratedFile {
  filePath: string
  previewPath?: string
  kind: ArtifactKind
}

type BlockType = 'h1' | 'h2' | 'h3' | 'p' | 'bullet' | 'numbered' | 'quote' | 'code'
interface Block {
  type: BlockType
  text: string
}

interface InlineRun {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function safeFilename(value: string, fallback: string, extension: string): string {
  let name = basename(value || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim()
  name = name.replace(/[. ]+$/g, '')
  if (!name) name = fallback
  if (!extname(name)) name += extension
  if (name.length > 120) {
    const ext = extname(name)
    name = name.slice(0, 120 - ext.length) + ext
  }
  return name
}

async function artifactTarget(
  workspace: string,
  filename: string,
  fallback: string,
  extension: string
): Promise<string> {
  const dir = join(workspace, 'artifacts')
  await fs.mkdir(dir, { recursive: true })
  const name = safeFilename(filename, fallback, extension)
  return resolveSafePath([workspace], join(dir, name), { mode: 'write' })
}

function parseInline(text: string): InlineRun[] {
  const runs: InlineRun[] = []
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index === undefined) continue
    if (match.index > last) runs.push({ text: text.slice(last, match.index) })
    const token = match[0]
    if (token.startsWith('**')) runs.push({ text: token.slice(2, -2), bold: true })
    else if (token.startsWith('`')) runs.push({ text: token.slice(1, -1), code: true })
    else runs.push({ text: token.slice(1, -1), italic: true })
    last = match.index + token.length
  }
  if (last < text.length) runs.push({ text: text.slice(last) })
  return runs.map((run) => ({ ...run, text: run.text.replace(/\\\*/g, '*') }))
}

function parseMarkdown(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let inCode = false
  let code: string[] = []
  let paragraph: string[] = []

  const flushParagraph = (): void => {
    if (!paragraph.length) return
    blocks.push({ type: 'p', text: paragraph.join(' ').trim() })
    paragraph = []
  }

  for (const rawLine of lines) {
    const line = rawLine.trimEnd()
    if (line.trim().startsWith('```')) {
      flushParagraph()
      if (inCode) {
        blocks.push({ type: 'code', text: code.join('\n') })
        code = []
      }
      inCode = !inCode
      continue
    }
    if (inCode) {
      code.push(rawLine)
      continue
    }
    if (!line.trim()) {
      flushParagraph()
      continue
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    if (heading) {
      flushParagraph()
      const level = heading[1].length
      blocks.push({ type: level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3', text: heading[2].trim() })
      continue
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    if (bullet) {
      flushParagraph()
      blocks.push({ type: 'bullet', text: bullet[1].trim() })
      continue
    }
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (numbered) {
      flushParagraph()
      blocks.push({ type: 'numbered', text: numbered[1].trim() })
      continue
    }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flushParagraph()
      blocks.push({ type: 'quote', text: quote[1].trim() })
      continue
    }
    paragraph.push(line.trim())
  }
  flushParagraph()
  if (inCode && code.length) blocks.push({ type: 'code', text: code.join('\n') })
  return blocks
}

function inlineHtml(text: string): string {
  return parseInline(text)
    .map((run) => {
      let html = escapeHtml(run.text)
      if (run.code) html = `<code>${html}</code>`
      if (run.italic) html = `<em>${html}</em>`
      if (run.bold) html = `<strong>${html}</strong>`
      return html
    })
    .join('')
}

function blocksToBody(blocks: Block[]): string {
  const parts: string[] = []
  let listType: 'ul' | 'ol' | null = null
  const closeList = (): void => {
    if (listType) {
      parts.push(`</${listType}>`)
      listType = null
    }
  }
  for (const block of blocks) {
    if (block.type === 'bullet' || block.type === 'numbered') {
      const wanted = block.type === 'bullet' ? 'ul' : 'ol'
      if (listType !== wanted) {
        closeList()
        parts.push(`<${wanted}>`)
        listType = wanted
      }
      parts.push(`<li>${inlineHtml(block.text)}</li>`)
      continue
    }
    closeList()
    if (block.type === 'h1') parts.push(`<h1>${inlineHtml(block.text)}</h1>`)
    else if (block.type === 'h2') parts.push(`<h2>${inlineHtml(block.text)}</h2>`)
    else if (block.type === 'h3') parts.push(`<h3>${inlineHtml(block.text)}</h3>`)
    else if (block.type === 'code') parts.push(`<pre><code>${escapeHtml(block.text)}</code></pre>`)
    else if (block.type === 'quote') parts.push(`<blockquote>${inlineHtml(block.text)}</blockquote>`)
    else parts.push(`<p>${inlineHtml(block.text)}</p>`)
  }
  closeList()
  return parts.join('\n')
}

function previewDocument(title: string, body: string, accent = '#14677C'): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 56px 64px; background: #ffffff; color: #101112;
    font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; line-height: 1.6; }
  main { max-width: 680px; margin: 0 auto; }
  h1, h2, h3 { color: #0c090a; }
  h1 { font-family: Georgia, "Times New Roman", serif; font-size: 2.3rem; line-height: 1.15; margin: 0 0 1.4rem; letter-spacing: -0.015em; }
  h2 { font-family: Georgia, "Times New Roman", serif; font-size: 1.3rem; margin: 2.1rem 0 0.6rem; letter-spacing: -0.01em; }
  h3 { font-size: 1.05rem; margin: 1.5rem 0 0.4rem; }
  p { margin: 0.65rem 0; orphans: 2; widows: 2; }
  ul, ol { padding-left: 1.4rem; margin: 0.6rem 0; }
  li { margin: 0.25rem 0; }
  blockquote { margin: 1.1rem 0; padding: 0.5rem 1rem; border-left: 3px solid ${accent}; color: #5a5f63; background: #f4f5f5; }
  pre { background: #101112; color: #f2f1ee; padding: 1rem 1.2rem; border-radius: 8px; overflow: auto; }
  code { font-family: "Cascadia Code", Consolas, monospace; font-size: 0.9em; }
  p code, li code { background: #f4f5f5; border: 1px solid #e4e7e8; color: #0c090a; padding: 0.1em 0.35em; border-radius: 4px; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: 0.92rem; font-variant-numeric: tabular-nums; }
  th, td { border: 0; border-bottom: 1px solid #e4e7e8; padding: 0.5rem 0.65rem; text-align: left; vertical-align: top; }
  th { border-bottom: 2px solid #0c090a; font-weight: 600; }
  img { max-width: 100%; height: auto; }
  .sheet-title { font-family: Georgia, serif; font-size: 1.5rem; margin: 1.6rem 0 0.6rem; }
  .slide { background: #fcfcfc; border: 1px solid #e4e7e8; border-radius: 10px; padding: 32px 36px; margin: 18px 0; aspect-ratio: 16/9; overflow: hidden; }
  .slide h2 { margin: 0 0 0.8rem; font-family: Georgia, serif; font-size: 1.7rem; }
  .slide li { margin: 0.4rem 0; }
  @media print { body { padding: 0; background: white; } }
</style></head><body><main>${body}</main></body></html>`
}

async function writePreview(targetFile: string, html: string): Promise<string> {
  const preview = `${targetFile}.preview.html`
  await fs.writeFile(preview, html, 'utf8')
  return preview
}

export async function generateDocx(workspace: string, spec: DocSpec): Promise<GeneratedFile> {
  const target = await artifactTarget(workspace, spec.filename, 'document', '.docx')
  const blocks = parseMarkdown(spec.markdown)
  const children: docx.Paragraph[] = []
  if (spec.title) {
    children.push(
      new docx.Paragraph({
        children: [new docx.TextRun({ text: spec.title, bold: true, font: 'Georgia', size: 40, color: '0C090A' })],
        spacing: { after: 320 }
      })
    )
  }

  const headingSizes: Record<'h1' | 'h2' | 'h3', number> = { h1: 30, h2: 26, h3: 24 }
  for (const block of blocks) {
    const isHeading = block.type === 'h1' || block.type === 'h2' || block.type === 'h3'
    const runs = parseInline(block.text).map(
      (run) =>
        new docx.TextRun({
          text: run.text,
          bold: run.bold || isHeading,
          italics: run.italic,
          font: run.code ? 'Consolas' : isHeading ? 'Georgia' : 'Segoe UI',
          color: run.code ? '14677C' : isHeading ? '0C090A' : '101112',
          size: isHeading ? headingSizes[block.type as 'h1' | 'h2' | 'h3'] : run.code ? 19 : 22
        })
    )
    const heading =
      block.type === 'h1'
        ? docx.HeadingLevel.HEADING_1
        : block.type === 'h2'
          ? docx.HeadingLevel.HEADING_2
          : block.type === 'h3'
            ? docx.HeadingLevel.HEADING_3
            : undefined
    if (block.type === 'code') {
      children.push(
        new docx.Paragraph({
          children: [
            new docx.TextRun({
              text: block.text,
              font: 'Consolas',
              size: 19,
              color: 'F2F1EE'
            })
          ],
          shading: { type: docx.ShadingType.CLEAR, fill: '101112' },
          spacing: { before: 120, after: 120 },
          indent: { left: 180, right: 180 }
        })
      )
      continue
    }
    children.push(
      new docx.Paragraph({
        children: runs.length ? runs : [new docx.TextRun({ text: block.text })],
        heading,
        keepNext: isHeading,
        bullet: block.type === 'bullet' ? { level: 0 } : undefined,
        indent: block.type === 'numbered' ? { left: 360, hanging: 240 } : block.type === 'quote' ? { left: 480 } : undefined,
        spacing: {
          before: heading ? 240 : 0,
          after: heading ? 80 : 160,
          line: 276,
          lineRule: docx.LineRuleType.AUTO
        },
        border:
          block.type === 'quote'
            ? {
                left: { style: docx.BorderStyle.SINGLE, size: 12, color: '14677C', space: 12 }
              }
            : undefined
      })
    )
  }

  const document = new docx.Document({
    creator: 'SelfImpulse',
    title: spec.title || basename(target),
    sections: [
      {
        properties: {
          page: { margin: { top: 1440, right: 1800, bottom: 1440, left: 1800 } }
        },
        children
      }
    ]
  })

  const buffer = await docx.Packer.toBuffer(document)
  await fs.writeFile(target, buffer)
  const previewHtml = previewDocument(
    spec.title || basename(target),
    (spec.title ? `<h1>${escapeHtml(spec.title)}</h1>` : '') + blocksToBody(blocks)
  )
  const preview = await writePreview(target, previewHtml)
  return { filePath: target, previewPath: preview, kind: 'document' }
}

export async function generateSpreadsheet(workspace: string, spec: SheetSpec): Promise<GeneratedFile> {
  const target = await artifactTarget(workspace, spec.filename, 'workbook', '.xlsx')
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'SelfImpulse'
  workbook.created = new Date()

  const previewParts: string[] = []
  const sheets = spec.sheets.length ? spec.sheets : [{ name: 'Sheet1', rows: [] }]
  for (const sheetSpec of sheets) {
    const worksheet = workbook.addWorksheet((sheetSpec.name || 'Sheet').slice(0, 31))
    const rows = sheetSpec.rows.length ? sheetSpec.rows : [['']]
    for (const row of rows) worksheet.addRow(row)
    // Header restraint per the craft ledger: bold ink text, one stronger rule
    // beneath, no candy fill. White-on-black header bars read as a template.
    const header = worksheet.getRow(1)
    header.font = { name: 'Segoe UI', bold: true, color: { argb: 'FF0C090A' } }
    header.height = 22
    header.eachCell((cell) => {
      cell.alignment = { vertical: 'middle' }
      cell.border = { bottom: { style: 'medium', color: { argb: 'FF0C090A' } } }
    })
    worksheet.views = [{ state: 'frozen', ySplit: 1 }]
    const columnCount = Math.max(...rows.map((row) => row.length), 1)
    for (let c = 1; c <= columnCount; c++) {
      const widths = rows.map((row) => String(row[c - 1] ?? '').length)
      worksheet.getColumn(c).width = Math.min(Math.max(12, ...widths) + 2, 60)
    }
    for (let r = 2; r <= rows.length; r++) {
      const row = worksheet.getRow(r)
      row.font = { name: 'Segoe UI', size: 11, color: { argb: 'FF101112' } }
      row.eachCell((cell) => {
        // Numbers right, text left, booleans centered: the analyst alignment
        // that makes columns scannable without reading every label.
        const value = cell.value
        const isNumber = typeof value === 'number' || (value instanceof Number)
        const isBoolean = typeof value === 'boolean'
        cell.alignment = {
          vertical: 'top',
          wrapText: true,
          horizontal: isNumber ? 'right' : isBoolean ? 'center' : 'left'
        }
        cell.border = {
          bottom: { style: 'hair', color: { argb: 'FFE4E7E8' } }
        }
      })
    }
    const tableRows = rows
      .map(
        (row) =>
          `<tr>${row
            .map((cell) => `<td>${escapeHtml(cell === null || cell === undefined ? '' : String(cell))}</td>`)
            .join('')}</tr>`
      )
      .join('\n')
    previewParts.push(`<h2 class="sheet-title">${escapeHtml(sheetSpec.name || 'Sheet')}</h2><table>${tableRows}</table>`)
  }

  await workbook.xlsx.writeFile(target)
  const previewHtml = previewDocument(
    spec.title || basename(target),
    (spec.title ? `<h1>${escapeHtml(spec.title)}</h1>` : '') + previewParts.join('\n')
  )
  const preview = await writePreview(target, previewHtml)
  return { filePath: target, previewPath: preview, kind: 'spreadsheet' }
}

export async function generatePresentation(workspace: string, spec: SlideSpec): Promise<GeneratedFile> {
  const target = await artifactTarget(workspace, spec.filename, 'presentation', '.pptx')
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  pptx.author = 'SelfImpulse'
  pptx.company = 'SelfImpulse'
  pptx.title = spec.title || basename(target)

  const titleSlide = pptx.addSlide()
  titleSlide.background = { color: '0C090A' }
  titleSlide.addShape(pptx.ShapeType.rect, {
    x: 0.82,
    y: 1.95,
    w: 0.9,
    h: 0.035,
    fill: { color: '14677C' },
    line: { type: 'none' }
  })
  titleSlide.addText(spec.title || 'Presentation', {
    x: 0.8,
    y: 2.15,
    w: 11.7,
    h: 1.4,
    fontFace: 'Georgia',
    fontSize: 40,
    bold: true,
    color: 'F2F1EE',
    valign: 'middle'
  })
  if (spec.subtitle) {
    titleSlide.addText(spec.subtitle, {
      x: 0.82,
      y: 3.6,
      w: 11,
      h: 0.7,
      fontFace: 'Segoe UI',
      fontSize: 16,
      color: '9AA3A6'
    })
  }
  titleSlide.addText('SELFIMPULSE', {
    x: 0.85,
    y: 6.8,
    w: 5,
    h: 0.3,
    fontFace: 'Segoe UI',
    fontSize: 9,
    charSpacing: 4,
    color: '14677C'
  })

  for (const slideSpec of spec.slides) {
    const slide = pptx.addSlide()
    slide.background = { color: 'FCFCFC' }
    slide.addText(slideSpec.title, {
      x: 0.8,
      y: 0.55,
      w: 11.7,
      h: 0.9,
      fontFace: 'Georgia',
      fontSize: 28,
      bold: true,
      color: '0C090A'
    })
    slide.addShape(pptx.ShapeType.rect, {
      x: 0.82,
      y: 1.52,
      w: 0.9,
      h: 0.05,
      fill: { color: '14677C' },
      line: { type: 'none' }
    })
    if (slideSpec.bullets?.length) {
      slide.addText(
        slideSpec.bullets.map((bullet) => ({
          text: bullet,
          options: { bullet: { code: '2022', color: '14677C' }, breakLine: true }
        })),
        {
          x: 0.9,
          y: 1.9,
          w: 11.4,
          h: 4.6,
          fontFace: 'Segoe UI',
          fontSize: 16,
          color: '191B1D',
          valign: 'top',
          paraSpaceAfter: 12
        }
      )
    }
    slide.addText('SELFIMPULSE', {
      x: 11.0,
      y: 6.9,
      w: 1.6,
      h: 0.25,
      fontFace: 'Segoe UI',
      fontSize: 8,
      charSpacing: 3,
      color: '575C5F',
      align: 'right'
    })
  }

  await pptx.writeFile({ fileName: target })

  const slidesHtml = spec.slides
    .map(
      (slide) =>
        `<section class="slide"><h2>${escapeHtml(slide.title)}</h2><ul>${(slide.bullets ?? [])
          .map((bullet) => `<li>${inlineHtml(bullet)}</li>`)
          .join('')}</ul></section>`
    )
    .join('\n')
  const previewHtml = previewDocument(
    spec.title || basename(target),
    (spec.title ? `<h1>${escapeHtml(spec.title)}</h1>` : '') + slidesHtml
  )
  const preview = await writePreview(target, previewHtml)
  return { filePath: target, previewPath: preview, kind: 'presentation' }
}

export async function generatePdf(workspace: string, spec: DocSpec): Promise<GeneratedFile> {
  const target = await artifactTarget(workspace, spec.filename, 'document', '.pdf')
  const blocks = parseMarkdown(spec.markdown)
  const html = previewDocument(
    spec.title || basename(target),
    (spec.title ? `<h1>${escapeHtml(spec.title)}</h1>` : '') + blocksToBody(blocks)
  )
  await printHtmlToPdf(target, html)
  return { filePath: target, kind: 'pdf' }
}

const PDF_PRINT_TIMEOUT_MS = 30_000

function sanitizeHtmlForPdf(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\b(href|src|action|xlink:href)\s*=\s*(["']?)\s*(?:javascript|vbscript|data:text\/html)[^"'\s>]*\2/gi,
      '$1=""'
    )
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

async function printHtmlToPdf(target: string, html: string): Promise<void> {
  const printable = html.replace(
    '</style>',
    ' @page { size: A4; margin: 16mm; } body { padding: 0; } </style>'
  )
  const source = `${target}.source.html`
  await fs.writeFile(source, printable, 'utf8')
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      ...secureWebPreferences({ devTools: false }).prefs,
      // Headless PDF printing renders untrusted/converted HTML, never the app shell.
      javascript: false
    }
  })
  try {
    await withTimeout(win.loadFile(source), PDF_PRINT_TIMEOUT_MS, 'PDF HTML load')
    const pdf = await withTimeout(
      win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }),
      PDF_PRINT_TIMEOUT_MS,
      'PDF rendering'
    )
    await fs.writeFile(target, pdf)
  } finally {
    win.destroy()
    await fs.rm(source, { force: true })
  }
}

export interface ConvertSpec {
  sourcePath: string
  filename?: string
}

/**
 * Converts a document the user already has instead of retyping it. Word files
 * go through mammoth's HTML conversion, so headings, lists, and tables survive;
 * the HTML is printed with the same pipeline as generated PDFs.
 */
export async function convertDocumentToPdf(
  workspace: string,
  spec: ConvertSpec
): Promise<GeneratedFile> {
  const ext = extname(spec.sourcePath).toLowerCase()
  /* Attachment storage prefixes the real name with an id (`att_<id>-`); a
   * deliverable should carry the name the user knows, not that prefix. */
  const stem =
    (basename(spec.sourcePath, ext) || 'document').replace(/^att_[0-9a-f]{8}-[0-9a-f]{3}-/i, '') ||
    'document'
  const target = await artifactTarget(workspace, spec.filename || `${stem}.pdf`, 'document', '.pdf')

  let body: string
  if (ext === '.docx') {
    const mammoth = await import('mammoth')
    const converted = await mammoth.convertToHtml({ path: spec.sourcePath })
    body = sanitizeHtmlForPdf(converted.value?.trim() || '') || '<p>(empty document)</p>'
  } else if (ext === '.md' || ext === '.markdown') {
    body = blocksToBody(parseMarkdown(await fs.readFile(spec.sourcePath, 'utf8')))
  } else if (ext === '.txt') {
    const text = await fs.readFile(spec.sourcePath, 'utf8')
    body = `<p>${escapeHtml(text).replace(/\r?\n/g, '<br>')}</p>`
  } else {
    throw new Error(
      `Cannot convert ${ext || 'this file'} to PDF. Supported formats: .docx, .md, .txt.`
    )
  }

  await printHtmlToPdf(target, previewDocument(stem, body))
  return { filePath: target, kind: 'pdf' }
}

/** Delegates to the single file-kind source of truth (`fileKinds.ts`). */
export function artifactKindForPath(filePath: string): ArtifactKind {
  return classifyPath(filePath)
}

/** Delegates to the single file-kind source of truth (`fileKinds.ts`). */
export function mimeForPath(filePath: string): string | undefined {
  return mimeFromKindTable(filePath)
}

export async function extractDocumentContent(filePath: string): Promise<string> {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.docx' || ext === '.doc') {
    const mammoth = await import('mammoth')
    const result = await mammoth.extractRawText({ path: filePath })
    return result.value?.trim() || '(empty document)'
  }
  if (ext === '.pdf') {
    const buffer = await fs.readFile(filePath)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfModule = (await import('pdf-parse')) as any
    const ParserClass = pdfModule.PDFParse ?? pdfModule.default ?? pdfModule
    const parser = new ParserClass({ data: buffer })
    try {
      if (typeof parser.load === 'function') await parser.load()
      const text = typeof parser.getText === 'function' ? await parser.getText() : await parser(buffer)
      return (typeof text === 'string' ? text : text?.text)?.trim() || '(empty PDF)'
    } finally {
      if (typeof parser.destroy === 'function') await parser.destroy()
    }
  }
  if (ext === '.xlsx' || ext === '.xls') {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(filePath)
    const sections: string[] = []
    workbook.eachSheet((worksheet) => {
      const rows: string[] = []
      rows.push(`### Sheet: ${worksheet.name}`)
      worksheet.eachRow({ includeEmpty: false }, (row) => {
        const values = Array.isArray(row.values)
          ? row.values.slice(1).map((v) => (v === null || v === undefined ? '' : String(v).trim()))
          : []
        if (values.length) {
          rows.push(`| ${values.join(' | ')} |`)
        }
      })
      if (rows.length > 1) {
        sections.push(rows.join('\n'))
      }
    })
    return sections.length ? sections.join('\n\n') : '(empty workbook)'
  }
  if (ext === '.zip') {
    const JSZip = (await import('jszip')).default
    const buffer = await fs.readFile(filePath)
    const zip = await JSZip.loadAsync(buffer)
    const list: string[] = []
    zip.forEach((relPath, file) => {
      list.push(`${file.dir ? '[DIR]' : '[FILE]'} ${relPath}`)
    })
    return `Archive: ${basename(filePath)} (${list.length} files)\n\nFiles:\n${list.slice(0, 100).join('\n')}${list.length > 100 ? `\n...and ${list.length - 100} more` : ''}`
  }
  return await fs.readFile(filePath, 'utf8')
}
