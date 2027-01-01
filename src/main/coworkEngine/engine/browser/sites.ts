/**
 * Generic site and page catalog structures for page-model driven browsing.
 */

import { createHash } from 'node:crypto'
import type { AXNode } from '../shared/apiContracts'

// ---------------------------------------------------------------------------
// Page model types
// ---------------------------------------------------------------------------

/** An actionable element declared by a page. */
export interface SiteInteractive {
  /** Selector that can be replayed or probed against a stored page model. */
  readonly selector: string
  readonly role: string
  readonly name: string
  /** Encoded intent: `verb:argument` (click, type, navigate, submit, and so on). */
  readonly action: string
}

/** A form input declared by a page. */
export interface PageFieldSpec {
  /** Label shown in the accessibility tree and matched by fill instructions. */
  readonly name: string
  readonly type: 'textbox' | 'select' | 'textarea'
  readonly selector: string
  /** Valid options, used when `type` is `select`. */
  readonly options?: readonly string[]
  /** Default value; a non-empty default satisfies required-field checks. */
  readonly value?: string
  /** Defaults to true: a submit is refused while the field is empty. */
  readonly required?: boolean
}

/** Declared outcome executed by the form engine after a successful submit. */
export type FormOutcomeSpec =
  | { readonly kind: 'navigate'; readonly target: string }
  | {
      readonly kind: 'cart'
      readonly sku: string
      readonly productName: string
      readonly unitPrice: number
      readonly qtyField?: string
    }
  | { readonly kind: 'dispatch'; readonly recordKind: string; readonly target?: string }
  | { readonly kind: 'confirm' }

/** A submit control declared by a page. */
export interface FormActionSpec {
  /** Selector of the submit control. */
  readonly selector: string
  readonly label: string
  readonly outcome: FormOutcomeSpec
  /** When true, execution stops and hands control to a human. */
  readonly consequential?: boolean
}

/** A deterministic, rebuildable page description. */
export interface SyntheticPage {
  readonly id: string
  readonly url: string
  readonly title: string
  readonly host: string
  readonly path: string
  readonly landmarkFingerprint: string
  readonly textPreview: string
  readonly axTree: AXNode
  readonly interactive: readonly SiteInteractive[]
  /** Marks a sign-in interstitial that must not be automated past. */
  readonly ssoInterstitial: boolean
  readonly fields?: readonly PageFieldSpec[]
  readonly formActions?: readonly FormActionSpec[]
}

/** Result of matching a URL against a catalog. */
export interface ResolvedPage {
  readonly page: SyntheticPage
  /** Normalized final URL; the query string is preserved for search pages. */
  readonly url: string
  readonly notFound: boolean
}

/** A (page, selector) pair that never executes without human confirmation. */
export interface ConsequentialActionSpec {
  /** Page-id prefix the rule applies to. */
  readonly pagePrefix: string
  readonly selector: string
  readonly reason: string
}

/** One entry in the registry-wide page catalog. */
export interface SitePageIndexEntry {
  readonly url: string
  readonly title: string
  readonly pageId: string
  readonly keywords: readonly string[]
  readonly summary: string
}

/** A per-page selector accelerator used by semantic resolution. */
export interface InstructionHint {
  /** Page-id prefix the hint applies to. */
  readonly pagePrefix: string
  readonly keywords: readonly string[]
  /** Selector template; `{id}` is substituted from the instruction or page id. */
  readonly selector: string
  readonly note: string
}

/** Resolves a non-static URL shape into a page model, or declines by returning null. */
export type DynamicPageResolver = (host: string, path: string, url: URL) => ResolvedPage | null

/** Immutable catalog consumed by URL resolution and catalog searches. */
export interface SiteCatalog {
  readonly hosts: readonly string[]
  readonly staticPages: ReadonlyMap<string, () => SyntheticPage>
  readonly dynamicResolvers: readonly DynamicPageResolver[]
  readonly index: readonly SitePageIndexEntry[]
  readonly consequentialActions: readonly ConsequentialActionSpec[]
  readonly instructionHints: readonly InstructionHint[]
}

/** Mutable builder for assembling a catalog from page definitions. */
export interface MutableSiteCatalog {
  addHost(host: string): void
  addStaticPage(host: string, path: string, factory: () => SyntheticPage): void
  addResolver(resolver: DynamicPageResolver): void
  addIndexEntry(entry: SitePageIndexEntry): void
  addConsequentialAction(spec: ConsequentialActionSpec): void
  addHint(hint: InstructionHint): void
  snapshot(): SiteCatalog
}

// ---------------------------------------------------------------------------
// Accessibility tree builders
// ---------------------------------------------------------------------------

/** Build one accessibility node. */
export function axNode(
  role: string,
  name: string,
  opts?: { value?: string | null; selector?: string | null; actionable?: boolean; children?: readonly AXNode[] },
): AXNode {
  return {
    role,
    name,
    value: opts?.value ?? null,
    children: opts?.children ?? [],
    actionable: opts?.actionable ?? false,
    selector: opts?.selector ?? null,
  }
}

/** Build an accessibility node for an actionable page element. */
export function axInteractive(element: SiteInteractive): AXNode {
  return axNode(element.role, element.name, { selector: element.selector, actionable: true })
}

/** Build a table node with a header row and body rows. */
export function tableAx(name: string, headers: readonly string[], rows: readonly (readonly string[])[]): AXNode {
  return axNode('table', name, {
    children: [
      axNode('row', 'header', { children: headers.map((header) => axNode('cell', header)) }),
      ...rows.map((row, index) =>
        axNode('row', `row ${index + 1}`, { children: row.map((cell) => axNode('cell', cell)) }),
      ),
    ],
  })
}

/** Build a page root with an optional navigation landmark and a main landmark. */
export function pageAx(
  title: string,
  mainChildren: readonly AXNode[],
  nav?: { label: string; links: readonly SiteInteractive[] },
): AXNode {
  const navChildren = nav
    ? [axNode('navigation', nav.label, { children: nav.links.map(axInteractive) })]
    : []
  return axNode('root', title, {
    children: [
      axNode('webarea', title, {
        children: [...navChildren, axNode('main', 'main', { children: [...mainChildren] })],
      }),
    ],
  })
}

/** Derive a stable fingerprint from a page id and its element selectors. */
export function fingerprintFor(pageId: string, interactive: readonly SiteInteractive[]): string {
  const seed = `${pageId}|${interactive.map((element) => element.selector).join('|')}`
  return createHash('sha256').update(seed).digest('hex').slice(0, 16)
}

/** Fill in the fingerprint of a page definition. */
export function finishPage(page: Omit<SyntheticPage, 'landmarkFingerprint'>): SyntheticPage {
  return { ...page, landmarkFingerprint: fingerprintFor(page.id, page.interactive) }
}

// ---------------------------------------------------------------------------
// Consequential actions and hints
// ---------------------------------------------------------------------------

/** Find the consequential registration for a (page id, selector) pair. */
export function findConsequentialAction(
  actions: readonly ConsequentialActionSpec[],
  pageId: string,
  selector: string,
): ConsequentialActionSpec | null {
  return actions.find((entry) => pageId.startsWith(entry.pagePrefix) && entry.selector === selector) ?? null
}

/**
 * Substitute the `{id}` placeholder in a hint selector: the first 3-6 digit run
 * in the instruction wins, otherwise the trailing digits of the page id.
 */
export function resolveHintSelector(hint: InstructionHint, pageId: string, instruction: string): string | null {
  if (!hint.selector.includes('{id}')) return hint.selector
  const fromInstruction = /(\d{3,6})/.exec(instruction)
  if (fromInstruction) return hint.selector.replace('{id}', fromInstruction[1])
  const fromPage = /(\d{3,6})\s*$/.exec(pageId)
  if (fromPage) return hint.selector.replace('{id}', fromPage[1])
  return null
}

// ---------------------------------------------------------------------------
// Fallback pages
// ---------------------------------------------------------------------------

/** Build the minimal page used at the start of a session. */
export function blankPage(): SyntheticPage {
  return finishPage({
    id: 'about:blank',
    url: 'about:blank',
    title: 'about:blank',
    host: '',
    path: '',
    textPreview: 'Blank page. Navigate to a registered URL to load a page model.',
    axTree: axNode('root', 'about:blank', {
      children: [axNode('webarea', 'about:blank', { children: [axNode('main', 'main')] })],
    }),
    interactive: [],
    ssoInterstitial: false,
  })
}

/** Build a deterministic page for an unregistered URL. */
export function notFoundPage(url: string, host: string, path: string, knownHosts: readonly string[]): SyntheticPage {
  const known = knownHosts.length > 0 ? knownHosts.join(', ') : 'none registered'
  return finishPage({
    id: `not-found:${host}${path}`,
    url,
    title: `404 Not Found — ${host}`,
    host,
    path,
    textPreview: `The page ${path} on ${host} does not exist in the catalog. Known hosts: ${known}. No interactive elements are available.`,
    axTree: pageAx(`404 Not Found — ${host}`, [
      axNode('heading', '404 Not Found'),
      axNode('text', `No page model exists for ${path}.`),
    ]),
    interactive: [],
    ssoInterstitial: false,
  })
}

// ---------------------------------------------------------------------------
// Catalog assembly and URL resolution
// ---------------------------------------------------------------------------

/** Assemble an empty, mutable page catalog. */
export function createSiteCatalog(): MutableSiteCatalog {
  const hosts = new Set<string>()
  const staticPages = new Map<string, () => SyntheticPage>()
  const dynamicResolvers: DynamicPageResolver[] = []
  const index: SitePageIndexEntry[] = []
  const consequentialActions: ConsequentialActionSpec[] = []
  const instructionHints: InstructionHint[] = []

  return {
    addHost(host): void {
      const trimmed = host.trim().toLowerCase()
      if (trimmed.length > 0) hosts.add(trimmed)
    },
    addStaticPage(host, path, factory): void {
      const normalized = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
      hosts.add(host.toLowerCase())
      staticPages.set(`${host.toLowerCase()}${normalized === '' ? '/' : normalized}`, factory)
    },
    addResolver(resolver): void {
      dynamicResolvers.push(resolver)
    },
    addIndexEntry(entry): void {
      index.push(entry)
    },
    addConsequentialAction(spec): void {
      consequentialActions.push(spec)
    },
    addHint(hint): void {
      instructionHints.push(hint)
    },
    snapshot(): SiteCatalog {
      return {
        hosts: [...hosts],
        staticPages: new Map(staticPages),
        dynamicResolvers: [...dynamicResolvers],
        index: [...index],
        consequentialActions: [...consequentialActions],
        instructionHints: [...instructionHints],
      }
    },
  }
}

/** An empty catalog: every URL except `about:blank` resolves to a 404 page. */
export const EMPTY_SITE_CATALOG: SiteCatalog = {
  hosts: [],
  staticPages: new Map(),
  dynamicResolvers: [],
  index: [],
  consequentialActions: [],
  instructionHints: [],
}

/**
 * Resolve an absolute URL against a catalog. Host and path are matched first by
 * dynamic resolvers, then by static factories; everything else is a 404 page.
 */
export function resolveUrl(rawUrl: string, catalog: SiteCatalog = EMPTY_SITE_CATALOG): ResolvedPage {
  const trimmed = rawUrl.trim()
  if (trimmed === 'about:blank') {
    return { page: blankPage(), url: 'about:blank', notFound: false }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    const url = trimmed.slice(0, 200)
    return { page: notFoundPage(url, '', '/', catalog.hosts), url, notFound: true }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      page: notFoundPage(parsed.toString(), parsed.host, parsed.pathname, catalog.hosts),
      url: parsed.toString(),
      notFound: true,
    }
  }

  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
    ? parsed.pathname.slice(0, -1)
    : parsed.pathname

  for (const resolver of catalog.dynamicResolvers) {
    const resolved = resolver(host, path, parsed)
    if (resolved !== null) return resolved
  }

  const key = `${host}${path === '' ? '/' : path}`
  const factory = catalog.staticPages.get(key)
  if (factory) {
    return {
      page: factory(),
      url: `https://${host}${path === '' ? '/' : path}${parsed.search}`,
      notFound: false,
    }
  }

  return {
    page: notFoundPage(parsed.toString(), host, path, catalog.hosts),
    url: parsed.toString(),
    notFound: true,
  }
}
