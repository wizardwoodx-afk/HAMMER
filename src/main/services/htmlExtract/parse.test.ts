import { describe, expect, it } from 'vitest'
import { MAX_HTML_BYTES, parseHtml, truncateToByteLimit } from './parse'
import { firstByTag, readableText, textOf } from './tree'

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('parseHtml', () => {
  it('decodes entities into plain text', async () => {
    const document = await parseHtml('<p>Tom &amp; Jerry &lt;3 &#169; &nbsp;end</p>')
    const paragraph = firstByTag(document, 'p')!
    expect(readableText(paragraph)).toBe('Tom & Jerry <3 © end')
  })

  it('recovers from malformed markup instead of failing', async () => {
    const document = await parseHtml('<p>one<p>two<div>three<ul><li>four</ul></div>')
    const body = firstByTag(document, 'body')!
    const text = textOf(body)
    expect(text).toContain('one')
    expect(text).toContain('two')
    expect(text).toContain('three')
    expect(text).toContain('four')
    expect(body.childNodes.filter((node) => 'tagName' in node && node.tagName === 'p')).toHaveLength(2)
  })

  it('caps huge input at the byte budget', async () => {
    const huge = `<p>${'x'.repeat(400_000)}</p>`
    const document = await parseHtml(huge, { maxBytes: 1_000 })
    const text = textOf(firstByTag(document, 'p')!)
    expect(text.length).toBeLessThan(1_000)
    expect(text).toMatch(/^x+$/)
  })

  it('never leaves an unpaired surrogate when the cap splits a multi-byte character', async () => {
    const document = await parseHtml(`<p>${'é'.repeat(500)}</p>`, { maxBytes: 20 })
    const text = textOf(firstByTag(document, 'p')!)
    expect(text.startsWith('é')).toBe(true)
    expect(text).not.toMatch(LONE_SURROGATE)
  })

  it('rejects a non-positive byte limit', async () => {
    await expect(parseHtml('<p>x</p>', { maxBytes: 0 })).rejects.toThrow(/positive integer/)
  })

  it('exposes a byte-scale default budget', () => {
    expect(MAX_HTML_BYTES).toBeGreaterThanOrEqual(2_000_000)
  })
})

describe('truncateToByteLimit', () => {
  it('returns short input unchanged', () => {
    expect(truncateToByteLimit('<p>ok</p>', 1_000)).toBe('<p>ok</p>')
  })

  it('keeps only the leading bytes of oversize input', () => {
    const cut = truncateToByteLimit('abcdef', 3)
    expect(cut).toBe('abc')
    expect(Buffer.byteLength(cut, 'utf8')).toBeLessThanOrEqual(3)
  })
})
