/**
 * Documents pipeline tests: template rendering, markdown analysis and
 * compilation, chart shaping, and the agent tool bridge.
 */

import { describe, expect, it } from 'vitest'
import type { ToolContext } from '../shared/tool'
import {
  markdown,
  renderTemplate,
  renderTemplateDetailed,
  validateTemplate,
  registerPartial,
  barChart,
  pieChart,
  scatterChart,
  fromTable,
  validateSpec,
  specToMarkdownBlock,
  compiler,
  markdownToHtml,
  markdownToText,
  documentsRenderTool,
} from './index'

const MEETING_DATA = {
  meetingDate: '2026-01-15',
  organizer: 'Ada',
  attendees: ['Ada', 'Lin'],
  agenda: [{ text: 'Review metrics' }],
  decisions: [{ status: 'agreed', title: 'Ship it', rationale: 'ready' }],
  actionItems: [{ title: 'Draft notes', owner: 'Ada', due: '2026-01-20' }],
  parkingLot: [],
  notes: 'Nothing else.',
}

describe('template engine', () => {
  it('interpolates nested paths and applies formatting filters', () => {
    const result = renderTemplate('Hello {{name | upper}} — {{count | number}}', {
      name: 'ada',
      count: 12345,
    })

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value).toBe('Hello ADA — 12,345')
  })

  it('renders each loops with arithmetic and an else branch for empty sources', () => {
    const template = '{{#each items}}{{@index + 1}}. {{name}}{{else}}empty{{/each}}'

    const filled = renderTemplate(template, { items: [{ name: 'a' }, { name: 'b' }] })
    expect(filled.ok).toBe(true)
    if (filled.ok) expect(filled.value).toBe('1. a2. b')

    const empty = renderTemplate(template, { items: [] })
    expect(empty.ok).toBe(true)
    if (empty.ok) expect(empty.value).toBe('empty')
  })

  it('evaluates if/else comparisons and reports missing paths as warnings', () => {
    const detail = renderTemplateDetailed(
      "{{#if status == 'high'}}critical{{else}}routine{{/if}} | {{missing}}",
      { status: 'high' },
    )

    expect(detail.ok).toBe(true)
    if (!detail.ok) return
    expect(detail.value.output).toBe('critical | ')
    expect(detail.value.missingPaths).toContain('missing')
    expect(detail.value.warnings.some((w) => w.message.includes("missing path 'missing'"))).toBe(true)
  })

  it('injects registered partials and keeps raw expressions unescaped', () => {
    registerPartial('testFooter', 'PARTIAL:{{name}}')

    const result = renderTemplate('{{{html}}} {{name}} {{> testFooter}}', {
      html: '<b>x</b>',
      name: '<Ann&>',
    })

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value).toBe('<b>x</b> &lt;Ann&amp;&gt;PARTIAL:&lt;Ann&amp;&gt;')
  })

  it('statically lists root-relative paths referenced by a template', () => {
    const result = validateTemplate('{{#each metrics}}{{name}} {{../period}}{{/each}}{{> docFooter}}')

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toContain('metrics')
    expect(result.value).toContain('metrics.*.name')
  })
})

describe('markdown toolkit', () => {
  it('extracts deduplicated heading anchors and renders a nested TOC', () => {
    const md = '# Alpha\n\n## Beta\n\n## Beta\n\ntext [link](https://example.com)\n'
    const toc = markdown.toc(md)

    expect(toc.map((entry) => entry.anchor)).toEqual(['alpha', 'beta', 'beta-1'])
    expect(markdown.renderTocTree(toc)).toBe(
      '- [Alpha](#alpha)\n  - [Beta](#beta)\n  - [Beta](#beta-1)',
    )

    const stats = markdown.stats(md)
    expect(stats.headings).toBe(3)
    expect(stats.links).toBe(1)
    expect(stats.words).toBeGreaterThan(0)
  })

  it('extracts and round-trips GFM tables with alignment', () => {
    const md = '| Name | Qty |\n| :--- | ---: |\n| A | 3 |\n| B | 12 |\n'
    const tables = markdown.extractTables(md)
    const table = tables[0]
    expect(table).toBeDefined()
    if (table === undefined) return

    expect(table.headers).toEqual(['Name', 'Qty'])
    expect(table.aligns).toEqual(['left', 'right'])
    expect(table.rows).toEqual([['A', '3'], ['B', '12']])

    const rendered = markdown.renderTable(table)
    expect(rendered).toContain('| Name')
    expect(rendered).toContain(':---')
  })

  it('hoists footnotes and summarizes a line diff by changed section', () => {
    const extracted = markdown.extractFootnotes('Text[^1].\n\n[^1]: Note text.\n')
    expect(extracted.footnotes).toHaveLength(1)
    expect(extracted.footnotes[0]?.label).toBe('1')
    expect(extracted.body).toContain('Text[^1].')
    expect(extracted.body).toContain('[^1]: Note text.')

    const diff = markdown.diffSummary('# A\none\n', '# A\ntwo\n')
    expect(diff.addedLines).toBe(1)
    expect(diff.removedLines).toBe(1)
    expect(diff.changedSections).toContain('A')
  })
})

describe('markdown compilation', () => {
  it('converts markdown blocks to escaped HTML with anchors, lists and tables', () => {
    const html = markdownToHtml(
      '# Hi\n\n**bold** and `code`\n\n- one\n- two\n\n| A | B |\n| --- | ---: |\n| 1 | 2 |\n',
    )

    expect(html).toContain('<h1 id="hi">Hi</h1>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<li>one</li>')
    expect(html).toContain('<table>')
    expect(html).toContain('text-align: right')
  })

  it('drops unsafe link targets and projects markdown to readable plain text', () => {
    const html = markdownToHtml('[x](javascript:alert(1))')
    expect(html).toContain('href="#"')

    const text = markdownToText('# Title\n\n**bold** `code`\n')
    expect(text).toContain('TITLE')
    expect(text).toContain('bold code')
  })
})

describe('chart shaping', () => {
  it('builds bar charts and rejects malformed series', () => {
    const built = barChart({
      title: 'Sales',
      categories: ['Q1', 'Q2'],
      series: [
        { label: 'A', values: [1, 2] },
        { label: 'B', values: [3, 4] },
      ],
    })

    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(built.value.type).toBe('bar')
      expect(built.value.data.labels).toEqual(['Q1', 'Q2'])
      expect(built.value.data.datasets).toHaveLength(2)
      expect(built.value.options.showLegend).toBe(true)
      expect(built.value.options.palette.length).toBeGreaterThanOrEqual(6)
    }

    const bad = barChart({ title: '', categories: ['Q1'], series: [{ label: 'A', values: [1] }] })
    expect(bad.ok).toBe(false)
  })

  it('shapes pie and scatter specs into a single transport format', () => {
    const pie = pieChart({ title: 'Mix', labels: ['a', 'b'], values: [1, 3] })
    expect(pie.ok).toBe(true)
    if (pie.ok) {
      expect(pie.value.type).toBe('pie')
      expect(pie.value.data.datasets[0]?.label).toBe('Share')
    }

    const scatter = scatterChart({ title: 'Points', points: [{ x: 1, y: 2, label: 'p1' }] })
    expect(scatter.ok).toBe(true)
    if (scatter.ok) expect(scatter.value.data.datasets[0]?.values).toEqual([1, 2])
  })

  it('lifts a GFM table into a chart block and validates external specs strictly', () => {
    const table = markdown.extractTables(
      '| Region | Sales |\n| --- | ---: |\n| North | $1,200 |\n| South | $900 |\n',
    )[0]
    expect(table).toBeDefined()
    if (table === undefined) return

    const chart = fromTable(table, { title: 'Regional sales', type: 'bar', valueColumns: ['Sales'] })
    expect(chart.ok).toBe(true)
    if (chart.ok) {
      const block = specToMarkdownBlock(chart.value)
      expect(block).toContain('```chart')
      expect(block).toContain('| North | 1200 |')
      expect(block).toContain('| South | 900 |')
    }

    const invalid = validateSpec({
      type: 'bar',
      title: 'x',
      data: { labels: ['a'], datasets: [{ label: 's', values: [1] }] },
      options: { showLegend: true, palette: ['#ffffff'] },
      unexpected: true,
    })
    expect(invalid.ok).toBe(false)
  })
})

describe('compiler', () => {
  it('renders a full template with a TOC and generated-at footer', async () => {
    const result = await compiler.compile({
      workspaceId: 'w1',
      templateSlug: 'meeting-notes',
      title: 'Standup',
      data: MEETING_DATA,
      format: 'markdown',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.format).toBe('markdown')
    expect(result.value.output).toContain('# Standup')
    expect(result.value.output).toContain('## Contents')
    expect(result.value.output).toContain('Draft notes')
    expect(result.value.output).toContain('template `meeting-notes`')
  })

  it('rejects a compile with missing required bindings', async () => {
    const result = await compiler.compile({
      workspaceId: 'w1',
      templateSlug: 'meeting-notes',
      title: 'Standup',
      data: { meetingDate: '2026-01-15' },
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('DOCUMENT_DATA_INVALID')
  })

  it('converts compiled output to html and text and degrades narratives without a completer', async () => {
    const html = await compiler.compile({
      workspaceId: 'w1',
      templateSlug: 'meeting-notes',
      title: 'Standup',
      data: MEETING_DATA,
      format: 'html',
    })
    expect(html.ok).toBe(true)
    if (html.ok) expect(html.value.output).toContain('<h1')

    const text = await compiler.compile({
      workspaceId: 'w1',
      templateSlug: 'meeting-notes',
      title: 'Standup',
      data: MEETING_DATA,
      format: 'text',
      narrativeSections: [{ placeholder: 'extra', prompt: 'Write a summary.' }],
    })
    expect(text.ok).toBe(true)
    if (text.ok) {
      expect(text.value.warnings.some((warning) => warning.includes('narrative'))).toBe(true)
      expect(text.value.output).not.toContain('<h1')
    }
  })
})

describe('documents.render tool', () => {
  const ctx: ToolContext = {
    runId: 'r1',
    workspaceRoot: '/workspace',
    principal: 'test',
    authorization: { mode: 'readonly', decidedAt: '2026-01-15T00:00:00.000Z' },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  }

  it('compiles a template and returns a bounded excerpt with a job id', async () => {
    const result = await documentsRenderTool.execute(
      { templateSlug: 'meeting-notes', title: 'Standup', data: MEETING_DATA },
      ctx,
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result?.output).toContain('Compiled document')
    expect(result.result?.jobId).toMatch(/^docjob-\d+$/)
    expect(result.result?.format).toBe('markdown')
  })

  it('reports an unknown template as a tool failure', async () => {
    const result = await documentsRenderTool.execute(
      { templateSlug: 'no-such-template', title: 'X', data: { a: 1 } },
      ctx,
    )

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error?.code).toBe('DOCUMENT_TEMPLATE_NOT_FOUND')
  })
})
