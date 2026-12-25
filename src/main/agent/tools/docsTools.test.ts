import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  docsReadTools,
  docsTools,
  docsWriteTools,
  pdfInfoTool,
  readDocxTool,
  readPdfTool,
  readXlsxTool,
  writeDocxTool,
  writeMarkdownTool,
  writePptxTool,
  writeXlsxTool
} from './docsTools'
import { getBuiltinTools } from './index'
import type { ToolContext } from './types'

function contextFor(workspace: string): ToolContext {
  return {
    task: { id: `task_docs_${randomUUID()}` } as unknown as ToolContext['task'],
    workspace,
    roots: [workspace],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

async function tempWorkspace(): Promise<string> {
  return fs.mkdtemp(join(tmpdir(), 'si-docstools-'))
}

async function cleanup(workspace: string): Promise<void> {
  await fs.rm(workspace, { recursive: true, force: true })
}

/** A minimal one-page PDF with a known title/author and one line of text. */
function makePdf(): Buffer {
  const stream = 'BT /F1 24 Tf 72 720 Td (Codename MOONLIT HARBOR) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R ' +
      '/Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Title (Moonlit Report) /Author (SelfImpulse Test) /Creator (docsTools.test) ' +
      '/Producer (docsTools.test) /CreationDate (D:20260101000000Z) >>'
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'utf8'))
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefStart = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  return Buffer.from(pdf, 'utf8')
}

describe('docsTools', () => {
  it('register reads in chat+cowork and writes in cowork only', () => {
    const chatNames = getBuiltinTools('chat').map((tool) => tool.name)
    const coworkNames = getBuiltinTools('cowork').map((tool) => tool.name)

    for (const tool of docsReadTools) {
      expect(chatNames).toContain(tool.name)
      expect(coworkNames).toContain(tool.name)
      expect(tool.sideEffect).toBe('read')
      expect(tool.approval).toBe('never')
    }
    for (const tool of docsWriteTools) {
      expect(coworkNames).toContain(tool.name)
      expect(chatNames).not.toContain(tool.name)
      expect(tool.sideEffect).toBe('write')
      expect(tool.risk).toBe('medium')
      expect(tool.approval).toBe('policy')
      expect(tool.requiresCapability).toBe('workspace')
    }
    expect(docsTools).toHaveLength(8)
  })

  it('round-trips docx with heading, paragraph and table', async () => {
    const workspace = await tempWorkspace()
    try {
      const ctx = contextFor(workspace)
      const written = await writeDocxTool.execute(
        {
          path: 'sub/report.docx',
          title: 'Quarterly Report',
          paragraphs: [
            { text: 'Quarterly Findings', style: 'heading1' },
            { text: 'The codename is MOONLIT HARBOR.', style: 'normal' }
          ],
          tables: [{ rows: [['Metric', 'Value'], ['Uplift', '14.6%']] }]
        },
        ctx
      )
      expect(written.isError).toBeFalsy()
      expect(written.content).toContain(join('sub', 'report.docx'))

      const read = await readDocxTool.execute({ path: 'sub/report.docx' }, ctx)
      expect(read.isError).toBeFalsy()
      expect(read.content).toContain('MOONLIT HARBOR')
      expect(read.content).toContain('Uplift')
      expect(read.content).toContain('# Quarterly Findings')
    } finally {
      await cleanup(workspace)
    }
  })

  it('round-trips xlsx with typed cells and ISO dates', async () => {
    const workspace = await tempWorkspace()
    try {
      const ctx = contextFor(workspace)
      const written = await writeXlsxTool.execute(
        {
          path: 'data/metrics.xlsx',
          sheets: [
            {
              name: 'Metrics',
              rows: [
                ['Metric', 'Value', 'Active', 'Note'],
                ['Uplift', 14.6, true, null]
              ]
            },
            {
              name: 'Dates',
              dates: true,
              rows: [
                ['Day', 'When'],
                ['Launch', '2026-01-15']
              ]
            }
          ]
        },
        ctx
      )
      expect(written.isError).toBeFalsy()

      const read = await readXlsxTool.execute({ path: 'data/metrics.xlsx' }, ctx)
      expect(read.isError).toBeFalsy()
      const payload = JSON.parse(read.content.slice(read.content.indexOf('\n\n') + 2))
      expect(payload.sheets).toHaveLength(2)
      expect(payload.sheets[0].rows[1]).toEqual(['Uplift', 14.6, true, null])
      expect(String(payload.sheets[1].rows[1][1])).toContain('2026-01-15')
    } finally {
      await cleanup(workspace)
    }
  })

  it('round-trips pptx slide text and speaker notes', async () => {
    const workspace = await tempWorkspace()
    try {
      const ctx = contextFor(workspace)
      const written = await writePptxTool.execute(
        {
          path: 'deck/strategy.pptx',
          title: 'Strategy',
          slides: [
            {
              title: 'Codename Slide',
              bullets: ['The codename is MOONLIT HARBOR', 'Second point'],
              notes: 'Speaker note: mention MOONLIT HARBOR quietly.'
            }
          ]
        },
        ctx
      )
      expect(written.isError).toBeFalsy()
      expect(written.content).toContain('1 slide(s)')

      const buffer = await fs.readFile(join(workspace, 'deck/strategy.pptx'))
      const JSZip = (await import('jszip')).default
      const zip = await JSZip.loadAsync(buffer)
      const slideXml = await zip.file('ppt/slides/slide1.xml')!.async('string')
      expect(slideXml).toContain('Codename Slide')
      expect(slideXml).toContain('MOONLIT HARBOR')
      const notesFile = zip.file('ppt/notesSlides/notesSlide1.xml')
      expect(notesFile).not.toBeNull()
      expect(await notesFile!.async('string')).toContain('MOONLIT HARBOR')
    } finally {
      await cleanup(workspace)
    }
  })

  it('writes markdown with normalized line endings and one final newline', async () => {
    const workspace = await tempWorkspace()
    try {
      const ctx = contextFor(workspace)
      const written = await writeMarkdownTool.execute(
        { path: 'notes.md', markdown: '# Notes\r\n\r\nCodename MOONLIT HARBOR\r\n\r\n' },
        ctx
      )
      expect(written.isError).toBeFalsy()
      expect(written.content).toContain('line endings normalized')
      const onDisk = await fs.readFile(join(workspace, 'notes.md'), 'utf8')
      expect(onDisk).toBe('# Notes\n\nCodename MOONLIT HARBOR\n')
    } finally {
      await cleanup(workspace)
    }
  })

  it('reads pdf text by page range and reports pdf_info metadata', async () => {
    const workspace = await tempWorkspace()
    try {
      const ctx = contextFor(workspace)
      await fs.writeFile(join(workspace, 'sample.pdf'), makePdf())

      const info = await pdfInfoTool.execute({ path: 'sample.pdf' }, ctx)
      expect(info.isError).toBeFalsy()
      expect(info.content).toContain('"pages": 1')
      expect(info.content).toContain('Moonlit Report')
      expect(info.content).toContain('SelfImpulse Test')

      const read = await readPdfTool.execute({ path: 'sample.pdf', first: 1, last: 1 }, ctx)
      expect(read.isError).toBeFalsy()
      expect(read.content).toContain('page 1 of 1')
      expect(read.content).toContain('MOONLIT HARBOR')

      const badRange = await readPdfTool.execute({ path: 'sample.pdf', first: 2, last: 1 }, ctx)
      expect(badRange.isError).toBe(true)
    } finally {
      await cleanup(workspace)
    }
  })

  it('refuses writes and reads outside the granted roots', async () => {
    const workspace = await tempWorkspace()
    const escapeName = `escape-${randomUUID()}.docx`
    const outsidePath = join(dirname(workspace), escapeName)
    try {
      const ctx = contextFor(workspace)
      const written = await writeDocxTool.execute(
        {
          path: `../${escapeName}`,
          title: 'Escape',
          paragraphs: [{ text: 'must not land', style: 'normal' }]
        },
        ctx
      )
      expect(written.isError).toBe(true)
      await expect(fs.stat(outsidePath)).rejects.toThrow()

      const read = await readPdfTool.execute({ path: '../outside.pdf' }, ctx)
      expect(read.isError).toBe(true)

      const wrongExt = await writeDocxTool.execute(
        { path: 'report.txt', title: 'Wrong', paragraphs: [{ text: 'x', style: 'normal' }] },
        ctx
      )
      expect(wrongExt.isError).toBe(true)
      expect(wrongExt.content).toContain('must end with .docx')
    } finally {
      await fs.rm(outsidePath, { force: true })
      await cleanup(workspace)
    }
  })

  it('refuses invalid sheet names before writing', async () => {
    const workspace = await tempWorkspace()
    try {
      const ctx = contextFor(workspace)
      const written = await writeXlsxTool.execute(
        { path: 'bad.xlsx', sheets: [{ name: 'Bad/Name', rows: [['a']] }] },
        ctx
      )
      expect(written.isError).toBe(true)
      await expect(fs.stat(join(workspace, 'bad.xlsx'))).rejects.toThrow()
    } finally {
      await cleanup(workspace)
    }
  })

  it('returns typed errors for malformed documents', async () => {
    const workspace = await tempWorkspace()
    try {
      const ctx = contextFor(workspace)
      await fs.writeFile(join(workspace, 'bad.xlsx'), 'this is not a workbook')
      await fs.writeFile(join(workspace, 'bad.pdf'), 'this is not a pdf')
      await fs.writeFile(join(workspace, 'bad.docx'), 'this is not a word document')

      const xlsx = await readXlsxTool.execute({ path: 'bad.xlsx' }, ctx)
      expect(xlsx.isError).toBe(true)
      expect(xlsx.content).toMatch(/^Error:/)

      const pdf = await readPdfTool.execute({ path: 'bad.pdf' }, ctx)
      expect(pdf.isError).toBe(true)
      expect(pdf.content).toMatch(/^Error:/)

      const docx = await readDocxTool.execute({ path: 'bad.docx' }, ctx)
      expect(docx.isError).toBe(true)
      expect(docx.content).toMatch(/^Error:/)
    } finally {
      await cleanup(workspace)
    }
  })
})
