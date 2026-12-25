/**
 * Bounded HTML parsing for first-party extraction.
 *
 * One page of markup is parsed into a parse5 document tree with the default
 * tree adapter (HTML5 error recovery, no regex parsing). The input is bounded
 * by a UTF-8 byte budget before parsing, so a hostile or runaway page never
 * hands the parser an unbounded string.
 *
 * parse5 ships ESM-only and the main bundle is CommonJS, so the parser is
 * reached through a cached dynamic import (the same shape the retired
 * third-party loader used) instead of a top-level require.
 */

import type { DefaultTreeAdapterTypes } from 'parse5'

export type HtmlDocument = DefaultTreeAdapterTypes.Document
export type HtmlElement = DefaultTreeAdapterTypes.Element
export type HtmlParentNode = DefaultTreeAdapterTypes.ParentNode
export type HtmlChildNode = DefaultTreeAdapterTypes.ChildNode
export type HtmlTextNode = DefaultTreeAdapterTypes.TextNode
export type HtmlNode = DefaultTreeAdapterTypes.Node

/** Default byte budget for one page of HTML; larger input is truncated, never parsed whole. */
export const MAX_HTML_BYTES = 5_000_000

export interface ParseHtmlOptions {
  /** Hard byte budget for the input, measured as UTF-8. Defaults to MAX_HTML_BYTES. */
  maxBytes?: number
}

let parse5Module: Promise<typeof import('parse5')> | undefined

function loadParse5(): Promise<typeof import('parse5')> {
  parse5Module ??= import('parse5')
  return parse5Module
}

/**
 * Truncates to a UTF-8 byte budget. The cut always lands on a decodable
 * boundary: a partial multi-byte sequence becomes the replacement character
 * instead of an unpaired surrogate.
 */
export function truncateToByteLimit(html: string, maxBytes: number): string {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error('HTML byte limit must be a positive integer.')
  }
  if (Buffer.byteLength(html, 'utf8') <= maxBytes) return html
  return Buffer.from(html, 'utf8').subarray(0, maxBytes).toString('utf8')
}

/**
 * Parses an HTML string into a parse5 document tree.
 *
 * The input is truncated to `maxBytes` first (see {@link truncateToByteLimit}),
 * so callers can feed fetched pages without a separate size check.
 */
export async function parseHtml(html: string, options: ParseHtmlOptions = {}): Promise<HtmlDocument> {
  const bounded = truncateToByteLimit(html, options.maxBytes ?? MAX_HTML_BYTES)
  const { parse } = await loadParse5()
  return parse(bounded)
}
