/**
 * Markdown-ish serializer for readable page text: headings, paragraphs,
 * fenced code, lists, blockquotes and tables. The walk is iterative and a
 * block that was already emitted is never descended into, so nested markup
 * is not serialized twice.
 */

import type { HtmlElement, HtmlNode } from './parse'
import { tableToRows } from './extract'
import { firstElement, getAttribute, isElement, isParentNode, textOf } from './tree'

const MARKDOWN_BLOCK_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'pre',
  'ul',
  'ol',
  'table',
  'blockquote'
])

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, '\\|')
}

function pushChildren(stack: HtmlNode[], parent: HtmlNode): void {
  if (!isParentNode(parent)) return
  for (let index = parent.childNodes.length - 1; index >= 0; index -= 1) {
    stack.push(parent.childNodes[index]!)
  }
}

function directListItems(element: HtmlElement): HtmlElement[] {
  return element.childNodes.filter(
    (child): child is HtmlElement => isElement(child) && child.tagName === 'li'
  )
}

function codeLanguage(code: HtmlElement | undefined): string {
  if (!code) return ''
  const classes = getAttribute(code, 'class') ?? ''
  for (const token of classes.split(/\s+/)) {
    if (token.startsWith('language-')) return token.slice('language-'.length)
  }
  return ''
}

function emitBlock(element: HtmlElement, lines: string[]): void {
  const tag = element.tagName

  if (/^h[1-6]$/.test(tag)) {
    const text = collapseWhitespace(textOf(element))
    if (text) lines.push(`${'#'.repeat(Number(tag[1]))} ${text}`)
    return
  }

  if (tag === 'p') {
    const text = collapseWhitespace(textOf(element))
    if (text) lines.push(text)
    return
  }

  if (tag === 'pre') {
    const code = textOf(element).trim()
    if (!code) return
    const codeElement = firstElement(element, (child) => child.tagName === 'code')
    const language = codeLanguage(codeElement)
    lines.push(`\`\`\`${language}`, code, '```')
    return
  }

  if (tag === 'blockquote') {
    const text = collapseWhitespace(textOf(element))
    if (text) lines.push(`> ${text}`)
    return
  }

  if (tag === 'ul' || tag === 'ol') {
    let index = 1
    for (const item of directListItems(element)) {
      const text = collapseWhitespace(textOf(item))
      if (!text) continue
      lines.push(tag === 'ul' ? `- ${text}` : `${index}. ${text}`)
      index += 1
    }
    return
  }

  if (tag === 'table') {
    const rows = tableToRows(element)
    if (rows.length === 0) return
    const header = rows[0]!
    lines.push(`| ${header.map(escapeTableCell).join(' | ')} |`)
    lines.push(`| ${header.map(() => '---').join(' | ')} |`)
    for (const row of rows.slice(1)) {
      lines.push(`| ${row.map(escapeTableCell).join(' | ')} |`)
    }
  }
}

/** Serializes the descendants of `root` (the root itself is a container) to markdown-ish text. */
export function toMarkdown(root: HtmlNode): string {
  const lines: string[] = []
  const stack: HtmlNode[] = []
  pushChildren(stack, root)
  while (stack.length > 0) {
    const node = stack.pop()!
    if (!isElement(node)) {
      pushChildren(stack, node)
      continue
    }
    if (MARKDOWN_BLOCK_TAGS.has(node.tagName)) {
      emitBlock(node, lines)
      lines.push('')
      continue
    }
    pushChildren(stack, node)
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
