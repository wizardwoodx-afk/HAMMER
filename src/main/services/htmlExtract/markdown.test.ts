import { describe, expect, it } from 'vitest'
import { parseHtml } from './parse'
import { toMarkdown } from './markdown'
import { firstByTag } from './tree'

describe('toMarkdown', () => {
  it('serializes headings, paragraphs, lists and code', async () => {
    const document = await parseHtml(
      '<body><h1>Title</h1><p>Hello <b>world</b>.</p><ul><li>One</li><li>Two</li></ul><ol><li>First</li><li>Second</li></ol><pre><code class="language-bash">curl -X GET</code></pre></body>'
    )
    expect(toMarkdown(document)).toBe(
      ['# Title', '', 'Hello world.', '', '- One', '- Two', '', '1. First', '2. Second', '', '```bash', 'curl -X GET', '```'].join('\n')
    )
  })

  it('serializes tables with a header separator row', async () => {
    const document = await parseHtml(
      '<table><tr><th>Field</th><th>Type</th></tr><tr><td>a|b</td><td>Data</td></tr></table>'
    )
    expect(toMarkdown(document)).toBe('| Field | Type |\n| --- | --- |\n| a\\|b | Data |')
  })

  it('serializes blockquotes as quoted text', async () => {
    const document = await parseHtml('<blockquote><p>quoted words</p></blockquote>')
    expect(toMarkdown(document)).toBe('> quoted words')
  })

  it('does not serialize nested blocks twice', async () => {
    const document = await parseHtml('<blockquote><p>once</p></blockquote><ul><li><p>item</p></li></ul>')
    expect(toMarkdown(document)).toBe('> once\n\n- item')
  })

  it('serializes only the descendants of the given root', async () => {
    const document = await parseHtml('<body><main><h2>Inside</h2></main></body>')
    const main = firstByTag(document, 'main')!
    expect(toMarkdown(main)).toBe('## Inside')
    expect(toMarkdown(firstByTag(document, 'h2')!)).toBe('')
  })

  it('emits nothing for inline-only content (callers fall back to plain text)', async () => {
    const document = await parseHtml('<div>plain text <span>inline</span></div>')
    expect(toMarkdown(document)).toBe('')
  })
})
