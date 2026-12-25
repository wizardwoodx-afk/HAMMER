/**
 * Page-model serialization, accessibility-tree utilities, and selector probing.
 */

import type { AXNode, BrowserPageModel } from '../shared/apiContracts'
import type { BrowserTier } from '../shared/domainConstants'
import type { SiteInteractive, SyntheticPage } from './sites'

/** The page-model shape retained between interactions. */
export interface StoredPageModel {
  readonly model: BrowserPageModel
  readonly interactive: readonly SiteInteractive[]
  readonly ssoInterstitial: boolean
}

/** Build a stored page model from a resolved page definition. */
export function buildStoredPageModel(page: SyntheticPage, tier: BrowserTier): StoredPageModel {
  return {
    model: {
      url: page.url,
      title: page.title,
      tier,
      landmarkFingerprint: page.landmarkFingerprint,
      axTree: page.axTree,
      textPreview: page.textPreview,
      interactiveCount: page.interactive.length,
    },
    interactive: page.interactive,
    ssoInterstitial: page.ssoInterstitial,
  }
}

/** Serialize a stored page model to its persistence form. */
export function serializeStoredPageModel(stored: StoredPageModel): string {
  return JSON.stringify(stored)
}

/** Parse a stored page model, returning null for absent or malformed payloads. */
export function deserializeStoredPageModel(json: string): StoredPageModel | null {
  if (!json || json === '{}' || json === '') return null
  try {
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Record<string, unknown>
    const model = record['model']
    if (typeof model !== 'object' || model === null) return null
    const modelRecord = model as Record<string, unknown>
    if (typeof modelRecord['url'] !== 'string' || typeof modelRecord['title'] !== 'string') return null
    const axTree = modelRecord['axTree']
    if (typeof axTree !== 'object' || axTree === null) return null
    const interactiveRaw = record['interactive']
    const interactive: SiteInteractive[] = Array.isArray(interactiveRaw)
      ? interactiveRaw
          .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
          .filter((entry) => typeof entry['selector'] === 'string' && typeof entry['role'] === 'string')
          .map((entry) => ({
            selector: entry['selector'] as string,
            role: entry['role'] as string,
            name: typeof entry['name'] === 'string' ? (entry['name'] as string) : '',
            action: typeof entry['action'] === 'string' ? (entry['action'] as string) : 'click:none',
          }))
      : []
    return {
      model: model as BrowserPageModel,
      interactive,
      ssoInterstitial: record['ssoInterstitial'] === true,
    }
  } catch {
    return null
  }
}

/** An actionable accessibility node carrying a selector. */
export interface FlattenedInteractive {
  readonly selector: string
  readonly role: string
  readonly name: string
}

/** Collect actionable nodes that carry a non-empty selector. */
export function flattenInteractive(node: AXNode): FlattenedInteractive[] {
  const found: FlattenedInteractive[] = []
  const walk = (current: AXNode): void => {
    if (current.actionable && current.selector !== null && current.selector.length > 0) {
      found.push({ selector: current.selector, role: current.role, name: current.name })
    }
    for (const child of current.children) walk(child)
  }
  walk(node)
  return found
}

/** Count actionable nodes, whether or not they carry a selector. */
export function countInteractive(node: AXNode): number {
  let count = node.actionable ? 1 : 0
  for (const child of node.children) count += countInteractive(child)
  return count
}

/** Render a depth-capped, one-line-per-node summary of an accessibility tree. */
export function axSummary(node: AXNode, maxDepth = 3): string[] {
  const lines: string[] = []
  const walk = (current: AXNode, depth: number): void => {
    if (depth > maxDepth) return
    const indent = '  '.repeat(depth)
    const selector = current.selector !== null ? ` [${current.selector}]` : ''
    const value = current.value !== null ? ` = ${current.value}` : ''
    lines.push(`${indent}- ${current.role} "${current.name}"${value}${selector}`)
    for (const child of current.children) walk(child, depth + 1)
  }
  walk(node, 0)
  return lines
}

/** Split a selector into comparable segments at `>>` and whitespace boundaries. */
function selectorSegments(selector: string): string[] {
  return selector
    .split(/>>/)
    .flatMap((part) => part.trim().split(/\s+/))
    .filter((segment) => segment.length > 0)
}

/** Extract the folded accessible name from a `text=Name` selector segment. */
function textDirective(segment: string): string | null {
  if (!segment.startsWith('text=')) return null
  const name = segment.slice('text='.length).trim().replace(/^["']|["']$/g, '')
  return name.length > 0 ? name.toLowerCase() : null
}

/**
 * Determine whether a page still contains an element matching a selector.
 * Matching is exact selector equality, then final-segment equality (so a cached
 * `.approve-btn` still matches after a wrapper id changes), then accessible-name
 * equality for `text=` directives.
 */
export function selectorProbe(
  interactive: readonly SiteInteractive[],
  selector: string,
): SiteInteractive | null {
  const probe = selector.trim()
  if (probe.length === 0) return null
  const probeSegments = selectorSegments(probe)
  const probeTail = probeSegments[probeSegments.length - 1] ?? probe
  const probeText = textDirective(probeTail)
  for (const element of interactive) {
    if (element.selector === probe) return element
    const elementSegments = selectorSegments(element.selector)
    const elementTail = elementSegments[elementSegments.length - 1] ?? element.selector
    if (probeTail === elementTail) return element
    if (probeText !== null && element.name.toLowerCase() === probeText) return element
  }
  return null
}

/** Probe a stored page model's interactive list with a selector. */
export function probeStoredPageModel(stored: StoredPageModel, selector: string): SiteInteractive | null {
  return selectorProbe(stored.interactive, selector)
}
