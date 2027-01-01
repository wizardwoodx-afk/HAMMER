/**
 * First-party HTML extraction.
 *
 * A bounded parse5 document tree plus typed helpers for everything this app
 * needs from a fetched page: readable text, tag/class/id selection, title and
 * meta tags, links, table rows, a main-content heuristic and a markdown-ish
 * serializer. No regex HTML parsing and no unbounded recursion.
 */

export * from './parse'
export * from './tree'
export * from './extract'
export * from './markdown'
