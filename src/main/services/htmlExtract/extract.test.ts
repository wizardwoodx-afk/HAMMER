import { describe, expect, it } from 'vitest'
import { parseHtml } from './parse'
import {
  collectLinks,
  documentTitle,
  largestTextBlock,
  mainContentRoot,
  metaContent,
  tableToRows
} from './extract'
import { firstByTag, textOf } from './tree'

describe('documentTitle and metaContent', () => {
  it('reads the title and meta description', async () => {
    const document = await parseHtml(
      '<html><head><title> Guide </title><meta name="description" content="All about it"><meta property="og:site_name" content="Docs"></head><body></body></html>'
    )
    expect(documentTitle(document)).toBe('Guide')
    expect(metaContent(document, 'description')).toBe('All about it')
    expect(metaContent(document, 'OG:site_name')).toBe('Docs')
    expect(metaContent(document, 'missing')).toBeUndefined()
  })

  it('returns empty title when the head has none', async () => {
    const document = await parseHtml('<p>no head tags</p>')
    expect(documentTitle(document)).toBe('')
  })
})

describe('collectLinks', () => {
  it('collects anchors in order, deduplicates by href, and keeps text', async () => {
    const document = await parseHtml(
      '<body><a href="/a"> First <b>link</b> </a><a href="/b"></a><a href="/a">again</a><a>no href</a></body>'
    )
    expect(collectLinks(document)).toEqual([
      { href: '/a', text: 'First link' },
      { href: '/b', text: '' }
    ])
  })

  it('searches only the descendants of the given root', async () => {
    const document = await parseHtml('<body><nav><a href="/nav">nav</a></nav><main><a href="/main">main</a></main></body>')
    const main = firstByTag(document, 'main')!
    expect(collectLinks(main)).toEqual([{ href: '/main', text: 'main' }])
  })
})

describe('tableToRows', () => {
  it('turns a table into trimmed cell rows', async () => {
    const document = await parseHtml(
      '<table><tr><th>Field</th><th> Type </th></tr><tr><td> name </td><td>Data\n type</td></tr></table>'
    )
    const table = firstByTag(document, 'table')!
    expect(tableToRows(table)).toEqual([
      ['Field', 'Type'],
      ['name', 'Data type']
    ])
  })
})

describe('main-content heuristics', () => {
  it('finds the explicit content container first in document order', async () => {
    const document = await parseHtml(
      '<body><article id="early">a</article><main>m</main></body>'
    )
    expect(textOf(mainContentRoot(document)!)).toBe('a')
  })

  it('recognizes role=main, content classes and the content id', async () => {
    const cases: Array<[string, string]> = [
      ['<div role="main">r</div>', 'r'],
      ['<div class="page content">c</div>', 'c'],
      ['<div class="documentation">d</div>', 'd'],
      ['<section id="content">i</section>', 'i']
    ]
    for (const [markup, expected] of cases) {
      const document = await parseHtml(`<body>${markup}</body>`)
      expect(textOf(mainContentRoot(document)!)).toBe(expected)
    }
  })

  it('returns undefined when the page has no explicit container', async () => {
    const document = await parseHtml('<body><p>plain</p></body>')
    expect(mainContentRoot(document)).toBeUndefined()
  })

  it('picks the container owning the most text, not the body', async () => {
    const document = await parseHtml(
      '<body><nav>small menu</nav><div id="shell"><section><h1>Big title</h1><p>' +
        'long form content '.repeat(50) +
        '</p></section></div></body>'
    )
    const best = largestTextBlock(document)
    expect(best.tagName).toBe('section')
    expect(textOf(best)).toContain('Big title')
  })

  it('falls back to the body when nothing holds text', async () => {
    const document = await parseHtml('<body><div></div></body>')
    expect(largestTextBlock(document).tagName).toBe('body')
  })

  it('handles deeply nested markup without recursion', async () => {
    const depth = 4_000
    const document = await parseHtml(`<body>${'<div>'.repeat(depth)}deep${'</div>'.repeat(depth)}</body>`)
    expect(textOf(largestTextBlock(document))).toContain('deep')
  })
})
