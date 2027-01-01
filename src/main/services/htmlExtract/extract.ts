/**
 * Structured page facts pulled from a parsed HTML document: title, meta
 * tags, links, table rows, and a main-content heuristic. All walks are
 * iterative and all text comes from the parsed tree, never a regex.
 */

import type { HtmlDocument, HtmlElement, HtmlNode } from './parse'
import {
  classNames,
  findElements,
  firstElement,
  getAttribute,
  isElement,
  isParentNode,
  isTextNode,
  textOf
} from './tree'

export interface HtmlLink {
  /** Raw href exactly as authored; it may be relative. */
  href: string
  /** Collapsed visible text of the anchor, empty when it has none. */
  text: string
}

/** The document's `<title>` text, trimmed; empty when there is none. */
export function documentTitle(document: HtmlDocument): string {
  const title = firstElement(document, (element) => element.tagName === 'title')
  return title ? textOf(title).trim() : ''
}

/** Content of the first `<meta>` whose `name` or `property` matches, case-insensitively. */
export function metaContent(document: HtmlDocument, key: string): string | undefined {
  const wanted = key.toLowerCase()
  const meta = firstElement(document, (element) => {
    if (element.tagName !== 'meta') return false
    const name = getAttribute(element, 'name') ?? getAttribute(element, 'property') ?? ''
    return name.toLowerCase() === wanted
  })
  return meta ? getAttribute(meta, 'content') : undefined
}

/**
 * Anchors with an href under `root`, in document order, deduplicated by the
 * raw href. The root itself is not inspected (it is a container, matching the
 * selector semantics the retired loader had).
 */
export function collectLinks(root: HtmlNode): HtmlLink[] {
  const links: HtmlLink[] = []
  const seen = new Set<string>()
  const stack: HtmlNode[] = []
  if (isParentNode(root)) {
    for (let index = root.childNodes.length - 1; index >= 0; index -= 1) {
      stack.push(root.childNodes[index]!)
    }
  }
  while (stack.length > 0) {
    const node = stack.pop()!
    if (isElement(node) && node.tagName === 'a') {
      const href = getAttribute(node, 'href')
      if (href && !seen.has(href)) {
        seen.add(href)
        links.push({ href, text: textOf(node).replace(/\s+/g, ' ').trim() })
      }
    }
    if (!isParentNode(node)) continue
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
      stack.push(node.childNodes[index]!)
    }
  }
  return links
}

/** Rows of a table as trimmed, whitespace-collapsed cell text. */
export function tableToRows(table: HtmlElement): string[][] {
  const rows: string[][] = []
  for (const row of findElements(table, (element) => element.tagName === 'tr')) {
    const cells: string[] = []
    for (const cell of findElements(row, (element) => element.tagName === 'th' || element.tagName === 'td')) {
      cells.push(textOf(cell).trim().replace(/\s+/g, ' '))
    }
    if (cells.length > 0) rows.push(cells)
  }
  return rows
}

/**
 * The first element in document order that looks like the page's content
 * container, or undefined when the page has no explicit one.
 */
export function mainContentRoot(document: HtmlDocument): HtmlElement | undefined {
  return firstElement(document, (element) => {
    const tag = element.tagName
    if (tag === 'main' || tag === 'article') return true
    if (getAttribute(element, 'role') === 'main') return true
    const classes = classNames(element)
    if (classes.includes('content') || classes.includes('documentation')) return true
    return getAttribute(element, 'id') === 'content'
  })
}

const TEXT_BLOCK_TAGS = new Set(['main', 'article', 'section', 'div', 'td', 'body'])

interface TextBlockFrame {
  node: HtmlNode
  owner: HtmlElement | undefined
}

/**
 * The content container holding the most text of its own, i.e. text not
 * already owned by a nested container. This avoids the trap of the body
 * always winning: a text node is credited to its nearest candidate ancestor,
 * so a content div outscores the body around it even though the body's total
 * text is larger.
 */
export function largestTextBlock(document: HtmlDocument): HtmlElement {
  const candidates = new Set<HtmlElement>()
  const collect: HtmlNode[] = [document]
  while (collect.length > 0) {
    const node = collect.pop()!
    if (isElement(node) && TEXT_BLOCK_TAGS.has(node.tagName)) candidates.add(node)
    if (!isParentNode(node)) continue
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
      collect.push(node.childNodes[index]!)
    }
  }

  const lengths = new Map<HtmlElement, number>()
  const stack: TextBlockFrame[] = [{ node: document, owner: undefined }]
  while (stack.length > 0) {
    const { node, owner } = stack.pop()!
    if (isTextNode(node)) {
      if (owner) lengths.set(owner, (lengths.get(owner) ?? 0) + node.value.trim().length)
      continue
    }
    if (!isParentNode(node)) continue
    const nextOwner = isElement(node) && candidates.has(node) ? node : owner
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
      stack.push({ node: node.childNodes[index]!, owner: nextOwner })
    }
  }

  let best: HtmlElement | undefined
  let bestLength = -1
  for (const candidate of candidates) {
    const length = lengths.get(candidate) ?? 0
    if (length > bestLength) {
      best = candidate
      bestLength = length
    }
  }
  if (best) return best
  const body = firstElement(document, (element) => element.tagName === 'body')
  if (body) return body
  throw new Error('HTML document has no body element.')
}
