/**
 * Iterative tree walking and selection over a parsed HTML document.
 *
 * Every walk uses an explicit stack, never recursion, so deeply nested
 * (or maliciously nested) markup cannot blow the call stack. Template
 * contents are deliberately not walked: they are inert markup that a
 * browser does not render, so extraction should not see them either.
 */

import type { HtmlChildNode, HtmlElement, HtmlNode, HtmlParentNode, HtmlTextNode } from './parse'

/** True when the node is an element (has a tag name). */
export function isElement(node: HtmlNode): node is HtmlElement {
  return 'tagName' in node
}

/** True when the node can hold children (document, fragment, element, template). */
export function isParentNode(node: HtmlNode): node is HtmlParentNode {
  return 'childNodes' in node
}

/** True when the node is a text node. */
export function isTextNode(node: HtmlNode): node is HtmlTextNode {
  return node.nodeName === '#text'
}

/** All elements matching a predicate, in document order. */
export function findElements(
  root: HtmlNode,
  predicate: (element: HtmlElement) => boolean
): HtmlElement[] {
  const found: HtmlElement[] = []
  const stack: HtmlNode[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (isElement(node) && predicate(node)) found.push(node)
    if (!isParentNode(node)) continue
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
      stack.push(node.childNodes[index]!)
    }
  }
  return found
}

/** The first element matching a predicate in document order, if any. */
export function firstElement(
  root: HtmlNode,
  predicate: (element: HtmlElement) => boolean
): HtmlElement | undefined {
  const stack: HtmlNode[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (isElement(node) && predicate(node)) return node
    if (!isParentNode(node)) continue
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
      stack.push(node.childNodes[index]!)
    }
  }
  return undefined
}

/** All elements whose tag name is one of `tags`, in document order. */
export function findByTag(root: HtmlNode, ...tags: string[]): HtmlElement[] {
  const wanted = new Set(tags.map((tag) => tag.toLowerCase()))
  return findElements(root, (element) => wanted.has(element.tagName.toLowerCase()))
}

/** The first element whose tag name is `tag`, if any. */
export function firstByTag(root: HtmlNode, tag: string): HtmlElement | undefined {
  const wanted = tag.toLowerCase()
  return firstElement(root, (element) => element.tagName.toLowerCase() === wanted)
}

/** All elements carrying a class token, in document order. */
export function findByClass(root: HtmlNode, className: string): HtmlElement[] {
  return findElements(root, (element) => classNames(element).includes(className))
}

/** The first element carrying a class token, if any. */
export function firstByClass(root: HtmlNode, className: string): HtmlElement | undefined {
  return firstElement(root, (element) => classNames(element).includes(className))
}

/** The element with the given id, if any. */
export function findById(root: HtmlNode, id: string): HtmlElement | undefined {
  return firstElement(root, (element) => getAttribute(element, 'id') === id)
}

/** The concatenated text of a node and its descendants, in document order. */
export function textOf(node: HtmlNode): string {
  const parts: string[] = []
  const stack: HtmlNode[] = [node]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (isTextNode(current)) {
      parts.push(current.value)
      continue
    }
    if (!isParentNode(current)) continue
    for (let index = current.childNodes.length - 1; index >= 0; index -= 1) {
      stack.push(current.childNodes[index]!)
    }
  }
  return parts.join('')
}

/** Removes every matching element (and its subtree) in place; returns how many went. */
export function removeElements(
  root: HtmlParentNode,
  predicate: (element: HtmlElement) => boolean
): number {
  let removed = 0
  const stack: HtmlParentNode[] = [root]
  while (stack.length > 0) {
    const parent = stack.pop()!
    const kept: HtmlChildNode[] = []
    for (const child of parent.childNodes) {
      if (isElement(child) && predicate(child)) {
        removed += 1
        continue
      }
      kept.push(child)
      if (isParentNode(child)) stack.push(child)
    }
    parent.childNodes = kept
  }
  return removed
}

/** Reads one attribute value, if the element carries it. */
export function getAttribute(element: HtmlElement, name: string): string | undefined {
  return element.attrs.find((attribute) => attribute.name === name)?.value
}

/** Class tokens carried by an element. */
export function classNames(element: HtmlElement): string[] {
  const value = getAttribute(element, 'class')
  return value ? value.split(/\s+/).filter(Boolean) : []
}

/** Collapses whitespace the way readable page text needs: runs to one space, blank runs to one break. */
export function normalizeReadableText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

/** The node's text, normalized for reading. */
export function readableText(node: HtmlNode): string {
  return normalizeReadableText(textOf(node))
}
