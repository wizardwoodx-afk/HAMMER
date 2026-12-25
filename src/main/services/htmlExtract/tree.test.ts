import { describe, expect, it } from 'vitest'
import { parseHtml } from './parse'
import {
  classNames,
  findByClass,
  findById,
  findByTag,
  findElements,
  firstByTag,
  getAttribute,
  isElement,
  isParentNode,
  normalizeReadableText,
  readableText,
  removeElements,
  textOf
} from './tree'

describe('tree walking and selection', () => {
  it('walks elements in document order', async () => {
    const document = await parseHtml('<div><h2>First</h2><section><h2>Second</h2></section></div>')
    const headings = findByTag(document, 'h2')
    expect(headings.map((heading) => textOf(heading))).toEqual(['First', 'Second'])
  })

  it('selects by class token and id', async () => {
    const document = await parseHtml(
      '<div class="layout wide" id="root"><p class="note">a</p><p class="notebook">b</p></div>'
    )
    expect(findByClass(document, 'wide')).toHaveLength(1)
    expect(findByClass(document, 'note').map(textOf)).toEqual(['a'])
    expect(findById(document, 'root')?.tagName).toBe('div')
    expect(findById(document, 'missing')).toBeUndefined()
  })

  it('exposes attributes and class tokens', async () => {
    const document = await parseHtml('<a href="/x" class="one  two" data-id="7">go</a>')
    const anchor = firstByTag(document, 'a')!
    expect(getAttribute(anchor, 'href')).toBe('/x')
    expect(getAttribute(anchor, 'missing')).toBeUndefined()
    expect(classNames(anchor)).toEqual(['one', 'two'])
  })

  it('removes matching elements and their subtrees', async () => {
    const document = await parseHtml(
      '<body><nav><a href="/hidden">menu</a></nav><p>keep</p><script>bad()</script></body>'
    )
    const removed = removeElements(document, (element) => element.tagName === 'nav' || element.tagName === 'script')
    expect(removed).toBe(2)
    const body = firstByTag(document, 'body')!
    expect(textOf(body)).toBe('keep')
    expect(findByTag(body, 'a')).toHaveLength(0)
  })

  it('ignores inert template content', async () => {
    const document = await parseHtml('<body><template><p>hidden</p></template><p>shown</p></body>')
    expect(textOf(firstByTag(document, 'body')!)).toBe('shown')
    expect(findElements(document, (element) => element.tagName === 'p').map(textOf)).toEqual(['shown'])
  })

  it('distinguishes element and parent nodes', async () => {
    const document = await parseHtml('<p>text</p>')
    const paragraph = firstByTag(document, 'p')!
    expect(isElement(paragraph)).toBe(true)
    expect(isParentNode(paragraph)).toBe(true)
    const text = paragraph.childNodes[0]!
    expect(isElement(text)).toBe(false)
    expect(isParentNode(text)).toBe(false)
  })

  it('reads text through nested markup', async () => {
    const document = await parseHtml('<p>Hello <b>bold</b> and <i>italic</i>.</p>')
    expect(textOf(firstByTag(document, 'p')!)).toBe('Hello bold and italic.')
  })
})

describe('readableText', () => {
  it('collapses horizontal runs and blank-line runs', async () => {
    const document = await parseHtml('<body><p>a   b</p>\n\n\n<p>c\t\td</p></body>')
    expect(readableText(firstByTag(document, 'body')!)).toBe('a b\n\nc d')
  })

  it('normalizes CRLF and keeps single line breaks', () => {
    expect(normalizeReadableText('  one\r\n\r\ntwo  \r\nthree  ')).toBe('one\n\ntwo \nthree')
  })
})
