/**
 * SelfImpulse — computer-use snapshot trees.
 *
 * The pure heart of the browser-control subsystem: turning raw Chrome
 * DevTools Protocol payloads into the serialized, ref-addressed snapshot an
 * agent reads, and back again.
 *
 * Two CDP payloads feed the builder:
 *
 * 1. **`DOM.getDocument`** (`DOM.Node` tree, requested with `depth: -1`,
 *    `pierce: true`) — the document structure. Every node carries a
 *    `nodeId` (per-agent, changes between snapshots) and a stable
 *    `backendNodeId` that survives across snapshots for the lifetime of the
 *    document — the latter is what refs resolve to for input injection.
 * 2. **`Accessibility.getFullAXTree`** (`Accessibility.AXNode[]`) — computed
 *    roles, accessible names and the parent/child structure the assistive
 *    technology view of the page exposes. This is the preferred source: it
 *    is what a screen reader (and the human takeover view) sees.
 *
 * The two are merged: AX nodes contribute `role`/`name`/`text`; their
 * `backendDOMNodeId` keys the ref table. When a page serves an empty or
 * trivially small AX tree (some canvas-heavy pages do), the builder falls
 * back to deriving roles from the DOM tree itself (`roleFromDomNode`), so a
 * snapshot is always a real tree of real elements — never an empty stub.
 *
 * The serialized form is the line-oriented, indented tree the agent consumes:
 *
 * ```text
 * - webarea "Example Domain" [ref=1]
 *   - heading "Example Domain" [ref=2]
 *   - paragraph [ref=3] text="This domain is for use in illustrative examples…"
 *   - link "More information..." [ref=4]
 * ```
 *
 * Refs are small dense integers assigned in tree order (document order), so
 * the same snapshot text always yields the same ref numbering, and
 * `parseRef` accepts exactly the `[ref=n]` marker (or the bare integer) that
 * the serialization emits. The ref→backendNodeId table travels with the
 * snapshot result, not in the text — the agent only ever sees `[ref=n]`.
 *
 * Bounds (`SNAPSHOT_MAX_NODES`, `SNAPSHOT_MAX_DEPTH`) keep pathological
 * pages from producing megabyte snapshots; truncation is recorded in the
 * result so the caller can report it honestly.
 *
 * Everything in this file is pure: no I/O, no browser imports at all — the
 * CDP payload types below are structural interfaces transcribed from the
 * DevTools protocol (`playwright-core/types/protocol.d.ts`), so snapshot
 * building is testable everywhere, browser or not.
 *
 * Design notes: the builders and validators below are pure functions over
 * the computer-use input contract (flat AX node array, CDP DOM
 * tree, in-page DOM walk). Additions, all optional and
 * backward-compatible with existing payloads:
 *
 * - `bounds` (CSS-pixel box) pass-through: a caller that already measured a
 *   node (box model / in-page walk) can attach it; builders copy valid
 *   bounds onto the snapshot node and the text renderer prints them. No
 *   builder fetches geometry itself — engine routing stays out of scope.
 * - `renderSnapshotText` is the primary name (`serializeSnapshot` is
 *   kept as an alias).
 * - `buildSnapshotTree` is a small dispatcher over the three
 *   builders for callers holding raw JSON of unknown shape.
 * - `buildSnapshotFromWalk` assigns refs in document (pre-)order like the
 *   AX/DOM builders.
 * - The action validators are appended
 *   below, composed by `validateComputerAction(action)`, a single
 *   dispatcher for every method.
 *
 * Nothing here launches a browser or touches one: CDP/Stagehand/Camoufox
 * engine routing is deliberately not part of this module.
 */

// ---------------------------------------------------------------------------
// Structural CDP payload types (transcribed from the DevTools protocol)
// ---------------------------------------------------------------------------

/**
 * The `DOM.Node` payload subset the builders consume (from
 * `DOM.getDocument`). `backendNodeId` is the stable address used for input
 * resolution; `nodeId` is per-agent and changes between snapshots.
 */
export interface CdpDomNode {
  nodeId: number
  parentId?: number
  backendNodeId: number
  nodeType: number
  nodeName: string
  localName: string
  nodeValue: string
  childNodeCount?: number
  children?: CdpDomNode[]
  /** Flat attribute array `[name1, value1, name2, value2, …]`. */
  attributes?: string[]
  documentURL?: string
  baseURL?: string
  contentDocument?: CdpDomNode
  shadowRoots?: CdpDomNode[]
  pseudoElements?: CdpDomNode[]
  templateContent?: CdpDomNode
  /** Adaptation: optional caller-measured CSS-pixel box (see `CdpAxNode`). */
  bounds?: SnapshotBounds
}

/** A CSS-pixel box for one snapshot node (caller-measured, never fetched here). */
export interface SnapshotBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Validate/normalize a caller-supplied bounds value, or null when it is not
 * a finite box with non-negative size. Invalid bounds are dropped, never
 * fatal: geometry is advisory for the text form, not load-bearing.
 */
export function normalizeSnapshotBounds(value: unknown): SnapshotBounds | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { x, y, width, height } = value as Record<string, unknown>
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 0 ||
    height < 0
  ) {
    return null
  }
  return { x, y, width, height }
}

/**
 * The `Accessibility.AXNode` payload subset (from
 * `Accessibility.getFullAXTree`). `ignored` nodes are skipped but their
 * children survive when they carry usable content.
 */
export interface CdpAxNode {
  /** Unique per-tree AX node identifier. */
  nodeId: string
  ignored: boolean
  ignoredReasons?: unknown
  /** Computed role, when the node has one. */
  role?: { value?: string }
  /** Computed accessible name, when the node has one. */
  name?: { value?: string }
  /** The node's value (input contents, text content) in AX value form. */
  value?: { value?: unknown }
  description?: { value?: string }
  properties?: unknown
  parentId?: string
  childIds?: string[]
  /** The backend id of the associated DOM node — the ref table's target. */
  backendDOMNodeId?: number
  frameId?: string
  /**
   * Adaptation: optional caller-measured CSS-pixel box, copied onto the
   * snapshot node when valid. Real CDP AX payloads do not carry geometry
   * (that comes from a separate box-model query, which lives with the
   * engines and is out of scope here).
   */
  bounds?: SnapshotBounds
}

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/**
 * One node of the accessibility-tree-ish snapshot with ref ids.
 * Exported through the module's public API as the agent-facing element type.
 */
export interface ElementSnapshot {
  /** Dense snapshot-order ref id; the address actions use. */
  ref: number
  /** AX role (lowercase, e.g. `webarea`, `button`, `textbox`) or derived DOM role. */
  role: string
  /** Accessible name (label, alt text, inner text — whatever names the node). */
  name: string
  /** Trimmed inner text content when it differs from the name (optional). */
  text?: string
  /** Caller-measured CSS-pixel box, when one was supplied with the input. */
  bounds?: SnapshotBounds
  children: ElementSnapshot[]
}

/** A built snapshot: the tree plus the resolvable ref table and bounds info. */
export interface BuiltSnapshot {
  /** Root node (the document `webarea`), possibly with children truncated. */
  root: ElementSnapshot
  /** ref → CDP backendNodeId (stable across snapshots) for input resolution. */
  refToBackendNodeId: ReadonlyMap<number, number>
  /** Number of nodes dropped by the max-nodes cap (0 when complete). */
  truncatedNodes: number
  /** True when the tree was built from the DOM fallback rather than the AX tree. */
  fromDomFallback: boolean
}

/** Options for `renderSnapshotText` (alias `serializeSnapshot`). */
export interface SerializeSnapshotOptions {
  /** Indent per level (default 2 spaces). */
  indent?: string
  /** Clip for `name` and `text` values (default 200 chars). */
  valueClip?: number
}

/** Options for `findNodesByText`. */
export interface FindByTextOptions {
  /** Maximum matches returned (default 16). */
  limit?: number
  /** Match the name exactly instead of by substring (default false). */
  exact?: boolean
}

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/** Hard cap on serialized snapshot nodes — beyond this the tree is truncated. */
export const SNAPSHOT_MAX_NODES = 2_000
/** Maximum tree depth walked/serialized (guards pathological nesting). */
export const SNAPSHOT_MAX_DEPTH = 48
/** Default clip for name/text values in the serialized form. */
export const SNAPSHOT_VALUE_CLIP = 200

// ---------------------------------------------------------------------------
// Ref parsing / serialization
// ---------------------------------------------------------------------------

/**
 * Parse a ref token back into its integer.
 *
 * Accepts exactly the forms this module's serializer (and a reasonable agent)
 * produce: the bare marker body `3`, the marker `[ref=3]`, or `ref=3`.
 * Returns null for anything else — never NaN, never a negative, never a
 * fraction.
 */
export function parseRef(token: string): number | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 24) return null
  let body = token.trim()
  if (body.startsWith('[') && body.endsWith(']')) body = body.slice(1, -1)
  if (body.startsWith('ref=')) body = body.slice(4)
  if (!/^\d{1,10}$/.test(body)) return null
  const n = Number(body)
  if (!Number.isSafeInteger(n) || n < 0) return null
  return n
}

/** All refs that appear in a serialized snapshot (or any text), in order. */
export function refsIn(text: string): number[] {
  const out: number[] = []
  if (typeof text !== 'string') return out
  const re = /\[ref=(\d{1,10})\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[1])
    if (Number.isSafeInteger(n)) out.push(n)
  }
  return out
}

/** Coerce an agent-supplied ref value (string or number) to an integer, or null. */
export function coerceRef(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null
  }
  return typeof value === 'string' ? parseRef(value) : null
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/**
 * Serialize a snapshot tree to the line-oriented text form.
 *
 * One node per line, `- role "name" [ref=n]`, indented one step per level,
 * with ` text="…"` appended when the node carries distinct text content.
 * Names are escaped (backslash and quote) and clipped.
 */
export function renderSnapshotText(root: ElementSnapshot, opts: SerializeSnapshotOptions = {}): string {
  const indent = opts.indent ?? '  '
  const clip = opts.valueClip ?? SNAPSHOT_VALUE_CLIP
  const lines: string[] = []
  writeNode(lines, root, 0, indent, clip)
  return lines.join('\n')
}

/** Alias for `renderSnapshotText`, kept for callers that use the older name. */
export const serializeSnapshot = renderSnapshotText

function writeNode(
  lines: string[],
  node: ElementSnapshot,
  depth: number,
  indent: string,
  clip: number
): void {
  if (depth > SNAPSHOT_MAX_DEPTH) return
  lines.push(describeNodeLine(node, depth, indent, clip))
  for (const child of node.children) {
    writeNode(lines, child, depth + 1, indent, clip)
  }
}

/** One serialized line for a node (exported for tests and diagnostics). */
export function describeNodeLine(
  node: ElementSnapshot,
  depth: number,
  indent: string,
  clip: number
): string {
  const pad = indent.repeat(depth)
  const role = node.role.length > 0 ? node.role : 'generic'
  const name = clipValue(node.name ?? '', clip)
  let line = `${pad}- ${role} "${escapeSnapshotValue(name)}" [ref=${node.ref}]`
  if (typeof node.text === 'string' && node.text.length > 0) {
    line += ` text="${escapeSnapshotValue(clipValue(node.text, clip))}"`
  }
  const bounds = normalizeSnapshotBounds(node.bounds)
  if (bounds !== null) {
    line += ` bounds=${Math.round(bounds.x)},${Math.round(bounds.y)},${Math.round(bounds.width)}x${Math.round(bounds.height)}`
  }
  return line
}

/** Escape a value for the quoted part of a serialized line. */
function escapeSnapshotValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim()
}

/** Clip a value to `max` characters with an honest ellipsis marker. */
export function clipValue(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/** Depth-first, document-order flatten of a tree (bounded by the caps). */
export function flattenSnapshot(root: ElementSnapshot): ElementSnapshot[] {
  const out: ElementSnapshot[] = []
  const walk = (node: ElementSnapshot, depth: number): void => {
    if (depth > SNAPSHOT_MAX_DEPTH) return
    out.push(node)
    if (out.length >= SNAPSHOT_MAX_NODES) return
    for (const child of node.children) {
      walk(child, depth + 1)
      if (out.length >= SNAPSHOT_MAX_NODES) return
    }
  }
  walk(root, 0)
  return out
}

/** Find a node by ref in the tree, or null when the ref is not present. */
export function findNodeByRef(root: ElementSnapshot, ref: number): ElementSnapshot | null {
  const hit = flattenSnapshot(root).find((n) => n.ref === ref)
  return hit ?? null
}

/**
 * Find nodes by accessible name / text.
 *
 * Case-insensitive substring match against both `name` and `text` (either
 * hitting is a match); with `exact: true` the name must equal the query
 * case-insensitively. Order is document order.
 */
export function findNodesByText(
  root: ElementSnapshot,
  query: string,
  opts: FindByTextOptions = {}
): ElementSnapshot[] {
  const limit = opts.limit ?? 16
  if (typeof query !== 'string' || query.trim().length === 0) return []
  const needle = query.trim().toLowerCase()
  const exact = opts.exact === true
  const matches: ElementSnapshot[] = []
  for (const node of flattenSnapshot(root)) {
    const name = (node.name ?? '').trim().toLowerCase()
    const text = (node.text ?? '').trim().toLowerCase()
    const hit = exact
      ? name === needle || text === needle
      : name.includes(needle) || text.includes(needle)
    if (hit) {
      matches.push(node)
      if (matches.length >= limit) break
    }
  }
  return matches
}

// ---------------------------------------------------------------------------
// Building from CDP payloads — accessibility tree (preferred)
// ---------------------------------------------------------------------------

/**
 * Build a snapshot from `Accessibility.getFullAXTree` nodes.
 *
 * AX nodes arrive as a flat array with `parentId`/`childIds` links; the
 * builder wires the structure, drops `ignored` nodes (keeping their children
 * when the ignored node is a structural container — the AX protocol reports
 * `ignored` nodes whose children are still relevant), assigns dense refs in
 * document order and records the backendNodeId for each.
 *
 * When the AX payload carries no usable root (empty array, no node with a
 * DOM mapping), returns null so the caller can fall back to the DOM tree.
 */
export function buildSnapshotFromAx(
  axNodes: ReadonlyArray<CdpAxNode>
): BuiltSnapshot | null {
  if (!Array.isArray(axNodes) || axNodes.length === 0) return null
  const byId = new Map<string, CdpAxNode>()
  for (const node of axNodes) {
    if (node && typeof node.nodeId === 'string') byId.set(node.nodeId, node)
  }
  if (byId.size === 0) return null

  // Roots: nodes no other node lists as a child. The AX protocol usually has
  // exactly one (the webarea); content-document roots can appear per frame.
  const referenced = new Set<string>()
  for (const node of byId.values()) {
    for (const childId of node.childIds ?? []) referenced.add(childId)
  }
  const roots: CdpAxNode[] = []
  for (const node of byId.values()) {
    if (!referenced.has(node.nodeId)) roots.push(node)
  }
  if (roots.length === 0) return null

  // Prefer the largest root (the webarea over stray frame roots).
  const root = roots.reduce<CdpAxNode | null>(
    (best, candidate) =>
      best === null || subtreeSize(candidate, byId, 0) >= subtreeSize(best, byId, 0)
        ? candidate
        : best,
    null
  )
  if (root === null) return null

  const refToBackendNodeId = new Map<number, number>()
  let nextRef = 1
  let truncatedNodes = 0

  const convert = (
    node: CdpAxNode,
    depth: number
  ): ElementSnapshot | null => {
    if (depth > SNAPSHOT_MAX_DEPTH) {
      truncatedNodes += countRemaining(node, byId, depth)
      return null
    }
    const name = axName(node)

    // An ignored, nameless container with exactly one existing child folds
    // into that child: the wrapper is invisible to assistive technology, so
    // it gets no ref (refs stay dense) and the child hoists into its place.
    if (node.ignored === true && name.length === 0) {
      const existing = (node.childIds ?? [])
        .map((childId) => byId.get(childId))
        .filter((child): child is CdpAxNode => child !== undefined)
      if (existing.length === 1) {
        const folded = convert(existing[0], depth + 1)
        if (folded !== null) return folded
      }
    }

    const role = axRole(node) ?? roleForIgnoredContainer(node, byId)
    const value = axValueText(node)
    const backend = typeof node.backendDOMNodeId === 'number' ? node.backendDOMNodeId : null

    // Refs are assigned in document order: a node's ref always precedes the
    // refs of everything inside it.
    if (nextRef > SNAPSHOT_MAX_NODES) {
      truncatedNodes += 1
      return null
    }
    const ref = nextRef++
    if (backend !== null) refToBackendNodeId.set(ref, backend)
    const children: ElementSnapshot[] = []
    for (const childId of node.childIds ?? []) {
      if (nextRef > SNAPSHOT_MAX_NODES) {
        truncatedNodes += countRemaining(node, byId, depth)
        break
      }
      const child = byId.get(childId)
      if (child === undefined) continue
      const converted = convert(child, depth + 1)
      if (converted !== null) children.push(converted)
    }
    const element: ElementSnapshot = {
      ref,
      role: role ?? 'generic',
      name,
      children
    }
    if (value !== null && value.length > 0 && value !== name) element.text = value
    const bounds = normalizeSnapshotBounds(node.bounds)
    if (bounds !== null) element.bounds = bounds
    return element
  }

  const elementRoot = convert(root, 0)
  if (elementRoot === null) return null
  if (refToBackendNodeId.size === 0) {
    // An AX tree where nothing maps back to the DOM cannot drive input.
    return null
  }
  return { root: elementRoot, refToBackendNodeId, truncatedNodes, fromDomFallback: false }
}

/** AX role string, when the node carries a usable one. */
function axRole(node: CdpAxNode): string | null {
  const role = node.role?.value
  if (typeof role === 'string' && role.length > 0) return role.toLowerCase()
  return null
}

/** AX accessible name string, when present. */
function axName(node: CdpAxNode): string {
  const name = node.name?.value
  if (typeof name === 'string') return name.trim().slice(0, SNAPSHOT_VALUE_CLIP * 2)
  return ''
}

/** AX value rendered as text (inputs' current value, text content). */
function axValueText(node: CdpAxNode): string | null {
  const value = node.value
  if (value === undefined || value === null) return null
  if (typeof value.value === 'string') return value.value.trim().slice(0, SNAPSHOT_VALUE_CLIP * 2)
  if (typeof value.value === 'number') return String(value.value)
  return null
}

/** Role for an ignored container whose children still matter (e.g. plain divs). */
function roleForIgnoredContainer(
  node: CdpAxNode,
  byId: Map<string, CdpAxNode>
): string | null {
  if (node.ignored !== true) return null
  const hasUsableDescendant = (node.childIds ?? []).some((id) => {
    const child = byId.get(id)
    return child !== undefined && (axRole(child) !== null || axName(child).length > 0)
  })
  return hasUsableDescendant || (node.childIds ?? []).length > 1 ? 'generic' : null
}

/** Count nodes in a subtree (bounded, for truncation accounting). */
function subtreeSize(
  node: CdpAxNode,
  byId: Map<string, CdpAxNode>,
  depth: number
): number {
  let count = 1
  if (depth > SNAPSHOT_MAX_DEPTH) return count
  for (const childId of node.childIds ?? []) {
    const child = byId.get(childId)
    if (child !== undefined) count += subtreeSize(child, byId, depth + 1)
  }
  return count
}

/** Count of descendant nodes not converted when a cap cut the walk short. */
function countRemaining(
  node: CdpAxNode,
  byId: Map<string, CdpAxNode>,
  depth: number
): number {
  return Math.max(0, subtreeSize(node, byId, depth) - 1)
}

// ---------------------------------------------------------------------------
// Building from CDP payloads — DOM tree (fallback)
// ---------------------------------------------------------------------------

/**
 * Build a snapshot from the `DOM.getDocument` node tree, deriving roles and
 * names from tags and attributes. Used when the accessibility payload is
 * unusable; also the structural source for the engines that only expose a
 * DOM walk.
 */
export function buildSnapshotFromDom(domRoot: CdpDomNode): BuiltSnapshot {
  const refToBackendNodeId = new Map<number, number>()
  let nextRef = 1
  let truncatedNodes = 0

  const convert = (node: CdpDomNode, depth: number): ElementSnapshot | null => {
    if (depth > SNAPSHOT_MAX_DEPTH) return null
    // Only element nodes participate; text folds into the parent's `text`.
    if (node.nodeType !== 1) return null
    const attrs = attributesToRecord(node.attributes ?? [])
    const role = roleFromDomNode(node, attrs)
    if (role === null) {
      // Not interesting on its own — still walk children.
      const children: ElementSnapshot[] = []
      collectChildren(node, depth, children)
      if (children.length === 0) return null
      if (children.length === 1) return children[0]
      const ref = nextRef++
      if (typeof node.backendNodeId === 'number') refToBackendNodeId.set(ref, node.backendNodeId)
      return { ref, role: 'generic', name: '', children }
    }
    if (nextRef > SNAPSHOT_MAX_NODES) {
      truncatedNodes++
      return null
    }
    const ref = nextRef++
    if (typeof node.backendNodeId === 'number') refToBackendNodeId.set(ref, node.backendNodeId)
    const children: ElementSnapshot[] = []
    collectChildren(node, depth, children)
    const name = nameFromDomNode(node, attrs)
    const element: ElementSnapshot = { ref, role, name, children }
    const text = ownTextContent(node)
    if (text !== null && text.length > 0 && text !== name) element.text = text
    const bounds = normalizeSnapshotBounds(node.bounds)
    if (bounds !== null) element.bounds = bounds
    return element
  }

  const collectChildren = (node: CdpDomNode, depth: number, out: ElementSnapshot[]): void => {
    for (const child of node.children ?? []) {
      if (nextRef > SNAPSHOT_MAX_NODES) {
        truncatedNodes++
        continue
      }
      const converted = convert(child, depth + 1)
      if (converted !== null) out.push(converted)
    }
    for (const shadowRoot of node.shadowRoots ?? []) {
      if (nextRef > SNAPSHOT_MAX_NODES) {
        truncatedNodes++
        continue
      }
      const converted = convert(shadowRoot, depth + 1)
      if (converted !== null) out.push(converted)
    }
    if (node.contentDocument !== undefined) {
      const converted = convert(node.contentDocument, depth + 1)
      if (converted !== null) out.push(converted)
    }
  }

  const elementRoot = convert(domRoot, 0)
  if (elementRoot !== null) {
    return { root: elementRoot, refToBackendNodeId, truncatedNodes, fromDomFallback: true }
  }
  // A document with no representable content: an honest single-node snapshot.
  const ref = nextRef++
  if (typeof domRoot.backendNodeId === 'number') refToBackendNodeId.set(ref, domRoot.backendNodeId)
  return {
    root: { ref, role: 'document', name: documentName(domRoot), children: [] },
    refToBackendNodeId,
    truncatedNodes,
    fromDomFallback: true
  }
}

/** The flat attribute array (`[name1, value1, …]`) as a record. */
export function attributesToRecord(flat: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i + 1 < flat.length; i += 2) out[flat[i]] = flat[i + 1]
  return out
}

/** Roles worth snapshotting; null = not interesting by itself. */
function roleFromDomNode(node: CdpDomNode, attrs: Record<string, string>): string | null {
  const explicitRole = attrs['role']
  if (typeof explicitRole === 'string' && explicitRole.trim().length > 0) {
    return explicitRole.trim().toLowerCase().split(/\s+/)[0]
  }
  const tag = node.localName.toLowerCase()
  switch (tag) {
    case 'a':
      return attrs['href'] !== undefined ? 'link' : null
    case 'button':
      return 'button'
    case 'input': {
      const type = (attrs['type'] ?? 'text').toLowerCase()
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'submit' || type === 'button' || type === 'reset') return 'button'
      if (type === 'file') return 'file'
      return 'textbox'
    }
    case 'select':
      return 'combobox'
    case 'textarea':
      return 'textbox'
    case 'option':
      return 'option'
    case 'img':
      return 'img'
    case 'canvas':
      return 'canvas'
    case 'video':
      return 'video'
    case 'audio':
      return 'audio'
    case 'form':
      return 'form'
    case 'label':
      return 'label'
    case 'table':
      return 'table'
    case 'details':
      return 'group'
    case 'summary':
      return 'button'
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return 'heading'
    case 'nav':
      return 'navigation'
    case 'main':
      return 'main'
    case 'article':
      return 'article'
    case 'section':
      return 'region'
    case 'ul':
    case 'ol':
      return 'list'
    case 'li':
      return 'listitem'
    case 'dialog':
      return 'dialog'
    default:
      return null
  }
}

/** Accessible-ish name for a DOM node. */
function nameFromDomNode(node: CdpDomNode, attrs: Record<string, string>): string {
  const candidates = [
    attrs['aria-label'],
    attrs['alt'],
    attrs['title'],
    attrs['placeholder'],
    attrs['value'],
    attrs['name'],
    attrs['id']
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim().slice(0, SNAPSHOT_VALUE_CLIP)
    }
  }
  const text = ownTextContent(node) ?? ''
  return text.slice(0, SNAPSHOT_VALUE_CLIP)
}

/** Direct text children joined (trimmed, clipped). */
function ownTextContent(node: CdpDomNode): string | null {
  const parts: string[] = []
  for (const child of node.children ?? []) {
    if (child.nodeType === 3) {
      const v = child.nodeValue.trim()
      if (v.length > 0) parts.push(v)
    }
  }
  if (parts.length === 0) return null
  return clipValue(parts.join(' ').replace(/\s+/g, ' '), SNAPSHOT_VALUE_CLIP)
}

/** Document name for the degenerate root-only snapshot. */
function documentName(domRoot: CdpDomNode): string {
  if (typeof domRoot.documentURL === 'string' && domRoot.documentURL.length > 0) {
    return domRoot.documentURL.slice(0, SNAPSHOT_VALUE_CLIP)
  }
  return ''
}

// ---------------------------------------------------------------------------
// Post-build helpers shared by the engines
// ---------------------------------------------------------------------------

/**
 * Merge an AX-derived snapshot with the DOM ref table: when the AX pass
 * produced no backendNodeId mappings (rare pages), the DOM build's table
 * fills the gap so actions still resolve. Refs are re-keyed by tree order,
 * matching how the engines number both builds (document order).
 */
export function backfillRefsFromDom(
  snapshot: BuiltSnapshot,
  domRoot: CdpDomNode
): BuiltSnapshot {
  if (snapshot.refToBackendNodeId.size > 0) return snapshot
  const domBuilt = buildSnapshotFromDom(domRoot)
  const domRefs = [...domBuilt.refToBackendNodeId.keys()].sort((a, b) => a - b)
  const axRefs = [...refsOfTree(snapshot.root)].sort((a, b) => a - b)
  const merged = new Map<number, number>()
  const count = Math.min(domRefs.length, axRefs.length)
  for (let i = 0; i < count; i++) {
    const backend = domBuilt.refToBackendNodeId.get(domRefs[i])
    if (backend !== undefined) merged.set(axRefs[i], backend)
  }
  return {
    ...snapshot,
    refToBackendNodeId: merged.size > 0 ? merged : snapshot.refToBackendNodeId,
    truncatedNodes: snapshot.truncatedNodes + domBuilt.truncatedNodes
  }
}

/** All refs in a tree, in walk order. */
function refsOfTree(root: ElementSnapshot): Set<number> {
  const refs = new Set<number>()
  for (const node of flattenSnapshot(root)) refs.add(node.ref)
  return refs
}

// ---------------------------------------------------------------------------
// In-page DOM walk (the camoufox engine's source)
// ---------------------------------------------------------------------------

/** One node of an in-page DOM walk result (plain JSON from `evaluate`). */
export interface DomWalkNode {
  tag: string
  role?: string
  name?: string
  text?: string
  selector?: string
  /** Adaptation: optional caller-measured CSS-pixel box for this node. */
  bounds?: SnapshotBounds
  children?: DomWalkNode[]
}

/**
 * Build from an in-page walk result. Returns the snapshot plus a
 * ref → selector map (the address the playwright-native engines use for
 * actions, since Firefox has no CDP backend ids).
 */
export function buildSnapshotFromWalk(
  walkRoot: DomWalkNode
): { snapshot: BuiltSnapshot; refToSelector: ReadonlyMap<number, string> } {
  const refToBackendNodeId = new Map<number, number>()
  const refToSelector = new Map<number, string>()
  let nextRef = 1
  let truncatedNodes = 0

  const convert = (node: DomWalkNode, depth: number): ElementSnapshot | null => {
    if (depth > SNAPSHOT_MAX_DEPTH) return null
    const role = (node.role ?? node.tag ?? '').toLowerCase()
    if (role.length === 0) return null
    // Refs are assigned pre-order (document order), matching the
    // AX/DOM builders.
    if (nextRef > SNAPSHOT_MAX_NODES) {
      truncatedNodes++
      return null
    }
    const ref = nextRef++
    const children: ElementSnapshot[] = []
    for (const child of node.children ?? []) {
      if (nextRef > SNAPSHOT_MAX_NODES) {
        truncatedNodes++
        continue
      }
      const converted = convert(child, depth + 1)
      if (converted !== null) children.push(converted)
    }
    const element: ElementSnapshot = {
      ref,
      role,
      name: (node.name ?? '').slice(0, SNAPSHOT_VALUE_CLIP),
      children
    }
    const text = (node.text ?? '').trim()
    if (text.length > 0 && text !== element.name) element.text = clipValue(text, SNAPSHOT_VALUE_CLIP)
    const bounds = normalizeSnapshotBounds(node.bounds)
    if (bounds !== null) element.bounds = bounds
    if (typeof node.selector === 'string' && node.selector.length > 0) {
      refToSelector.set(ref, node.selector)
      // Walk snapshots have no CDP backend ids; the ref keys itself so the
      // ref table stays queryable for presence checks.
      refToBackendNodeId.set(ref, ref)
    }
    return element
  }

  const elementRoot = convert(walkRoot, 0)
  if (elementRoot === null) {
    const ref = nextRef++
    return {
      snapshot: {
        root: { ref, role: 'document', name: '', children: [] },
        refToBackendNodeId,
        truncatedNodes,
        fromDomFallback: true
      },
      refToSelector
    }
  }
  return {
    snapshot: { root: elementRoot, refToBackendNodeId, truncatedNodes, fromDomFallback: true },
    refToSelector
  }
}

// ---------------------------------------------------------------------------
// Unified entry point over the three builders
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Build a compact snapshot tree from raw accessibility/DOM JSON of whichever
 * shape the caller holds, dispatching on shape:
 *
 * - an array → flat AX nodes (`buildSnapshotFromAx`); null when the AX
 *   payload carries no usable DOM-mapped root (caller may then fall back);
 * - an object with `nodeType`/`nodeName` → CDP DOM tree
 *   (`buildSnapshotFromDom`);
 * - an object with `tag`/`role`/`children` → nested in-page walk tree
 *   (`buildSnapshotFromWalk`, returning only its snapshot — callers that
 *   need the ref→selector table should call that builder directly);
 * - anything else → null.
 *
 * Refs are dense per snapshot and assigned in document order by all three
 * builders, subject to `SNAPSHOT_MAX_NODES` / `SNAPSHOT_MAX_DEPTH`.
 */
export function buildSnapshotTree(input: unknown): BuiltSnapshot | null {
  if (Array.isArray(input)) {
    return buildSnapshotFromAx(input as CdpAxNode[])
  }
  if (!isRecord(input)) return null
  if ('nodeType' in input && 'nodeName' in input) {
    return buildSnapshotFromDom(input as unknown as CdpDomNode)
  }
  if ('tag' in input || 'role' in input || 'children' in input) {
    return buildSnapshotFromWalk(input as unknown as DomWalkNode).snapshot
  }
  return null
}

// ---------------------------------------------------------------------------
// Action validation
// ---------------------------------------------------------------------------
//
// Each engine method has its own validator (`validateKeyCombo`, `mergeFillFields`,
// …) and `validateComputerAction` composes them into one action-object
// validator at the end of this section. `ActionResult` is
// defined locally — this module imports no session/engine code.

/** The honest per-action result every input method returns. */
export interface ActionResult {
  ok: boolean
  detail: string
}

/** Maximum length of any `ActionResult.detail` (long pages must not leak in). */
export const ACTION_DETAIL_MAX = 400

/** Build a success result with an honest, clipped detail. */
export function okResult(detail: string): ActionResult {
  return { ok: true, detail: clipDetail(detail) }
}

/** Build a failure result with an honest, clipped detail. */
export function failResult(detail: string): ActionResult {
  return { ok: false, detail: clipDetail(detail) }
}

/** Clip a detail string to the bounded length, marking truncation. */
export function clipDetail(detail: string): string {
  if (typeof detail !== 'string') return ''
  const clean = detail.replace(/\s+/g, ' ').trim()
  if (clean.length <= ACTION_DETAIL_MAX) return clean
  return `${clean.slice(0, ACTION_DETAIL_MAX - 1)}…`
}

/** Validate an agent-supplied ref: a decimal integer string (or `[ref=n]`). */
export function validateRefToken(
  ref: string,
  label = 'ref'
): { ok: true; ref: number } | { ok: false; reason: string } {
  if (typeof ref !== 'string' || ref.length === 0) {
    return { ok: false, reason: `${label} must be a ref string from the latest snapshot` }
  }
  let body = ref.trim()
  if (body.startsWith('[') && body.endsWith(']')) body = body.slice(1, -1)
  if (body.startsWith('ref=')) body = body.slice(4)
  if (!/^\d{1,10}$/.test(body)) {
    return {
      ok: false,
      reason: `${label} "${clipDetail(ref)}" is not a [ref=n] from the latest snapshot`
    }
  }
  const n = Number(body)
  if (!Number.isSafeInteger(n) || n < 1) {
    return { ok: false, reason: `${label} ${n} is not a positive ref` }
  }
  return { ok: true, ref: n }
}

/** Modifier names accepted in combos. */
export const KEY_MODIFIERS = ['Control', 'Alt', 'Shift', 'Meta'] as const
export type KeyModifier = (typeof KEY_MODIFIERS)[number]

/** Non-printable keys an agent may press (navigation + editing + function row). */
export const SUPPORTED_KEYS: readonly string[] = [
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)
]

/** Aliases agents commonly use, normalized to canonical names. */
const KEY_ALIASES: Readonly<Record<string, string>> = {
  return: 'Enter',
  ctrl: 'Control',
  control: 'Control',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  super: 'Meta',
  win: 'Meta',
  esc: 'Escape',
  del: 'Delete',
  ins: 'Insert',
  pgup: 'PageUp',
  pgdn: 'PageDown',
  pagedown: 'PageDown',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  spacebar: 'Space'
}

/**
 * OS/window shortcuts that quit, close or destroy the host application or
 * its windows. Pressing any of these from an agent could kill the desktop
 * app itself (or log the OS user out), so they are refused at validation
 * time — before any input is dispatched. Matching is case-insensitive and
 * modifier-order-insensitive: `Meta+q` is the same chord as `Meta+Q`.
 */
export const BLOCKED_OS_SHORTCUTS: ReadonlySet<string> = new Set<string>([
  'Meta+Q',
  'Meta+W',
  'Meta+Shift+W',
  'Meta+Shift+Q',
  'Meta+M',
  'Meta+H',
  'Alt+F4',
  'Alt+Shift+Q',
  'Control+Alt+Delete',
  'Control+Alt+Backspace',
  'Control+Q',
  'Control+Shift+Q',
  'Control+W'
])

function blockedSignature(canonical: string): string {
  const parts = canonical.split('+')
  const key = (parts.pop() ?? '').toLowerCase()
  const modifiers = parts.map((m) => m.toLowerCase()).sort()
  return [...modifiers, key].join('+')
}

const BLOCKED_SIGNATURES: ReadonlySet<string> = new Set<string>(
  [...BLOCKED_OS_SHORTCUTS].map((c) => blockedSignature(c))
)

/** A parsed key combo: the final key plus the ordered modifier set. */
export interface ParsedKeyCombo {
  key: string
  modifiers: KeyModifier[]
  /** Canonical form, e.g. `Control+Shift+T`. */
  canonical: string
}

function canonicalModifierOrder(modifiers: readonly KeyModifier[]): KeyModifier[] {
  return [...modifiers].sort((a, b) => KEY_MODIFIERS.indexOf(a) - KEY_MODIFIERS.indexOf(b))
}

/** Parse a key combo string. Returns a reason on any malformed input. */
export function parseKeyCombo(
  key: string
): { ok: true; combo: ParsedKeyCombo } | { ok: false; reason: string } {
  if (typeof key !== 'string' || key.length === 0) {
    return { ok: false, reason: 'key must be a non-empty string (e.g. "Enter", "Control+a")' }
  }
  if (key.length > 64) {
    return { ok: false, reason: 'key combo is too long to be a key (max 64 chars)' }
  }
  const parts = key.split('+').map((p) => p.trim())
  if (parts.some((p) => p.length === 0)) {
    return {
      ok: false,
      reason: `key combo "${clipDetail(key)}" has an empty segment (double "+" or trailing "+")`
    }
  }
  if (parts.length > 4) {
    return { ok: false, reason: 'key combo has too many parts (max 3 modifiers + 1 key)' }
  }
  const modifiers: KeyModifier[] = []
  let finalKey: string | null = null
  const seen = new Set<string>()
  for (const part of parts) {
    const canonical = canonicalKeyName(part)
    if (canonical === null) {
      return {
        ok: false,
        reason: `unknown key "${clipDetail(part)}" (supported: letters, digits, punctuation, ${SUPPORTED_KEYS.slice(0, 6).join('/')}/…)`
      }
    }
    if (KEY_MODIFIERS.includes(canonical as KeyModifier)) {
      if (seen.has(canonical)) {
        return { ok: false, reason: `modifier ${canonical} appears twice in "${clipDetail(key)}"` }
      }
      seen.add(canonical)
      modifiers.push(canonical as KeyModifier)
    } else if (finalKey === null) {
      finalKey = canonical
    } else {
      return { ok: false, reason: `"${clipDetail(key)}" contains two non-modifier keys` }
    }
  }
  if (finalKey === null) {
    return { ok: false, reason: `"${clipDetail(key)}" is only modifiers; a combo needs a final key` }
  }
  const ordered = canonicalModifierOrder(modifiers)
  const combo: ParsedKeyCombo = {
    key: finalKey,
    modifiers: ordered,
    canonical: [...ordered, finalKey].join('+')
  }
  return { ok: true, combo }
}

/**
 * Validate a key combo for dispatch: parse it, then refuse the OS-quit
 * shortcuts. Returns the parsed combo when safe.
 */
export function validateKeyCombo(
  key: string
): { ok: true; combo: ParsedKeyCombo } | { ok: false; reason: string } {
  const parsed = parseKeyCombo(key)
  if (!parsed.ok) return parsed
  const { combo } = parsed
  if (BLOCKED_SIGNATURES.has(blockedSignature(combo.canonical))) {
    return {
      ok: false,
      reason: `${combo.canonical} is an OS-level shortcut that quits or closes the application and is refused (browser sessions cannot kill the host)`
    }
  }
  return parsed
}

/** Canonical key name for one combo part, or null when unsupported. */
export function canonicalKeyName(part: string): string | null {
  if (part.length === 0 || part.length > 12) return null
  const lower = part.toLowerCase()
  const alias = KEY_ALIASES[lower]
  if (alias !== undefined) return alias
  if (SUPPORTED_KEYS.some((k) => k.toLowerCase() === lower)) {
    return SUPPORTED_KEYS.find((k) => k.toLowerCase() === lower) as string
  }
  if (part.length === 1) {
    const code = part.charCodeAt(0)
    if (code >= 0x21 && code <= 0x7e) return part
    if (part === ' ') return 'Space'
  }
  return null
}

/** `windowsVirtualKeyCode` values for the non-printable keys. */
export const VIRTUAL_KEY_CODES: Readonly<Record<string, number>> = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
  Insert: 45,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  Space: 32,
  F1: 112,
  F2: 113,
  F3: 114,
  F4: 115,
  F5: 116,
  F6: 117,
  F7: 118,
  F8: 119,
  F9: 120,
  F10: 121,
  F11: 122,
  F12: 123,
  Control: 17,
  Alt: 18,
  Shift: 16,
  Meta: 91
}

/** `windowsVirtualKeyCode` for a canonical key name. */
export function keyCodeFor(key: string): number {
  const known = VIRTUAL_KEY_CODES[key]
  if (known !== undefined) return known
  if (key.length === 1) return key.toUpperCase().charCodeAt(0)
  return 0
}

/** USB `code` string for a canonical key (used in `Input.dispatchKeyEvent`). */
export function keyCodeString(key: string): string | undefined {
  const codes: Readonly<Record<string, string>> = {
    Enter: 'Enter',
    Tab: 'Tab',
    Escape: 'Escape',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    Space: 'Space',
    Control: 'ControlLeft',
    Alt: 'AltLeft',
    Shift: 'ShiftLeft',
    Meta: 'MetaLeft'
  }
  const mapped = codes[key]
  if (mapped !== undefined) return mapped
  if (/^F\d{1,2}$/.test(key)) return key
  if (key.length === 1) {
    if (/[a-z]/i.test(key)) return `Key${key.toUpperCase()}`
    if (/[0-9]/.test(key)) return `Digit${key}`
  }
  return undefined
}

/** True when the key name is a single printable character (text-bearing). */
export function isPrintableKey(key: string): boolean {
  return key.length === 1 && !KEY_MODIFIERS.includes(key as KeyModifier)
}

/** A CDP quad: 8 floats, four (x, y) corners in order. */
export type CdpQuad = readonly number[]

/** A resolved point in CSS pixels. */
export interface Point {
  x: number
  y: number
}

/**
 * Resolve the click point of a CDP box-model quad: the center of the quad's
 * bounding box, computed from the four corners. Returns null for a quad
 * that is degenerate (fewer than 8 numbers, non-finite, or zero area).
 */
export function quadToPoint(quad: CdpQuad): Point | null {
  if (!Array.isArray(quad) || quad.length !== 8) return null
  for (const v of quad) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null
  }
  const xs = [quad[0], quad[2], quad[4], quad[6]]
  const ys = [quad[1], quad[3], quad[5], quad[7]]
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  if (maxX - minX < 1 || maxY - minY < 1) return null
  return { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) }
}

/**
 * Clamp a point into the live viewport so injected input always lands on
 * the page. Points fully outside (negative beyond a tolerance or past the
 * edges) fail: clicking outside the page cannot hit a ref.
 */
export function pointInsideViewport(
  point: Point,
  viewport: { width: number; height: number }
): { ok: true; point: Point } | { ok: false; reason: string } {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return { ok: false, reason: 'ref resolves to a non-finite position (element not rendered?)' }
  }
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { ok: false, reason: 'viewport size is unknown; re-snapshot before acting' }
  }
  if (point.x < 0 || point.y < 0 || point.x > viewport.width || point.y > viewport.height) {
    return {
      ok: false,
      reason: `ref at (${Math.round(point.x)}, ${Math.round(point.y)}) is outside the viewport ${viewport.width}x${viewport.height}; scroll it into view first`
    }
  }
  return { ok: true, point }
}

/**
 * Interpolate drag waypoints from one point to another (human-ish: a fixed
 * number of steps, easing in the middle). Used by the drag injection.
 */
export function dragWaypoints(from: Point, to: Point, steps = 8): Point[] {
  const count = Math.max(2, Math.min(24, Math.trunc(steps)))
  const points: Point[] = []
  for (let i = 1; i < count; i++) {
    const t = i / count
    const ease = t * t * (3 - 2 * t)
    points.push({
      x: Math.round(from.x + (to.x - from.x) * ease),
      y: Math.round(from.y + (to.y - from.y) * ease)
    })
  }
  points.push({ x: to.x, y: to.y })
  return points
}

/** One scroll unit = one wheel notch = this many CSS pixels. */
export const SCROLL_UNIT_PX = 120
/** Bounds for the `amount` parameter (wheel notches per scroll action). */
export const SCROLL_MIN_UNITS = 1
export const SCROLL_MAX_UNITS = 20
export const SCROLL_DEFAULT_UNITS = 3

/**
 * Normalize a scroll request into pixel deltas. `amount` is wheel notches,
 * clamped into [1, 20]; `up` scrolls toward the document start (negative
 * deltaY), `down` toward the end (positive).
 */
export function normalizeScroll(
  direction: 'up' | 'down',
  amount?: number
): { deltaX: number; deltaY: number; units: number } {
  const dir: 'up' | 'down' = direction === 'up' ? 'up' : 'down'
  let units = SCROLL_DEFAULT_UNITS
  if (typeof amount === 'number' && Number.isFinite(amount)) {
    units = Math.trunc(amount)
    if (units < SCROLL_MIN_UNITS) units = SCROLL_MIN_UNITS
    if (units > SCROLL_MAX_UNITS) units = SCROLL_MAX_UNITS
  }
  const magnitude = units * SCROLL_UNIT_PX
  const deltaY = dir === 'up' ? -magnitude : magnitude
  return { deltaX: 0, deltaY, units }
}

/** One fill entry: the ref to fill and the value to put in it. */
export interface FillFieldInput {
  ref: string
  value: string
}

/** Maximum fields per fill action (a form with more than this is a page, not a form). */
export const FILL_MAX_FIELDS = 32
/** Maximum characters per field value. */
export const FILL_MAX_VALUE_CHARS = 10_000
/** Maximum total characters across all field values in one action. */
export const FILL_MAX_TOTAL_CHARS = 40_000

/**
 * Merge and validate a fill-fields list:
 *
 * - rows with duplicate refs are merged, the last value for a ref wins;
 * - each ref must be a valid `[ref=n]` token (errors report the row index);
 * - each value must be a string within the per-field and total caps;
 * - the merged list preserves first-appearance order.
 *
 * Note the total-cap accounting adds every row's length before
 * merging, so three rows for two refs count all three lengths. Retained.
 */
export function mergeFillFields(
  fields: ReadonlyArray<{ ref: string; value: string }>
): { ok: true; fields: FillFieldInput[] } | { ok: false; reason: string } {
  if (!Array.isArray(fields)) {
    return { ok: false, reason: 'fill_fields requires an array of { ref, value } rows' }
  }
  if (fields.length === 0) {
    return { ok: false, reason: 'fill_fields requires at least one { ref, value } row' }
  }
  if (fields.length > FILL_MAX_FIELDS) {
    return { ok: false, reason: `fill_fields has ${fields.length} rows; the maximum is ${FILL_MAX_FIELDS}` }
  }
  const order: number[] = []
  const byRef = new Map<number, string>()
  let total = 0
  for (let i = 0; i < fields.length; i++) {
    const row = fields[i]
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      return { ok: false, reason: `fill_fields row ${i} is not an object` }
    }
    const ref = (row as { ref?: unknown }).ref
    const value = (row as { value?: unknown }).value
    if (typeof ref !== 'string') {
      return { ok: false, reason: `fill_fields row ${i}: ref must be a string` }
    }
    const parsedRef = validateRefToken(ref, `fill_fields row ${i} ref`)
    if (!parsedRef.ok) return { ok: false, reason: parsedRef.reason }
    if (typeof value !== 'string') {
      return { ok: false, reason: `fill_fields row ${i}: value must be a string` }
    }
    if (value.length > FILL_MAX_VALUE_CHARS) {
      return { ok: false, reason: `fill_fields row ${i}: value exceeds ${FILL_MAX_VALUE_CHARS} characters` }
    }
    const nextTotal = total + value.length
    if (nextTotal > FILL_MAX_TOTAL_CHARS) {
      return { ok: false, reason: `fill_fields exceeds ${FILL_MAX_TOTAL_CHARS} total characters across values` }
    }
    total = nextTotal
    const refNumber = parsedRef.ref
    if (!byRef.has(refNumber)) order.push(refNumber)
    byRef.set(refNumber, value)
  }
  const merged: FillFieldInput[] = order.map((refNumber) => ({
    ref: String(refNumber),
    value: byRef.get(refNumber) as string
  }))
  return { ok: true, fields: merged }
}

/** Bounds for `navigate` URLs (the SSRF guard does the real check). */
export const NAVIGATE_URL_MAX = 2_048

/** Shape-check a navigate URL before the session runs the SSRF guard. */
export function assertUrlShape(url: string): { ok: true } | { ok: false; reason: string } {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return { ok: false, reason: 'url must be a non-empty string' }
  }
  if (url.length > NAVIGATE_URL_MAX) {
    return { ok: false, reason: `url exceeds ${NAVIGATE_URL_MAX} characters` }
  }
  return { ok: true }
}

/** Bounds for `uploadFiles` path lists. */
export const UPLOAD_MAX_FILES = 8

/** Shape-check an upload path list (existence is checked by the session). */
export function assertUploadPaths(
  paths: ReadonlyArray<string>
): { ok: true } | { ok: false; reason: string } {
  if (!Array.isArray(paths)) {
    return { ok: false, reason: 'upload_files requires an array of absolute file paths' }
  }
  if (paths.length === 0) {
    return { ok: false, reason: 'upload_files requires at least one path' }
  }
  if (paths.length > UPLOAD_MAX_FILES) {
    return { ok: false, reason: `upload_files accepts at most ${UPLOAD_MAX_FILES} paths per action` }
  }
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i]
    if (typeof p !== 'string' || p.length === 0) {
      return { ok: false, reason: `upload_files path ${i} is not a non-empty string` }
    }
    if (!p.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(p)) {
      return { ok: false, reason: `upload_files path ${i} must be absolute: ${clipDetail(p)}` }
    }
  }
  return { ok: true }
}

/** Bounds for `evaluate` expressions. */
export const EVALUATE_MAX_CHARS = 100_000

/** Shape-check an evaluate expression (the IIFE wrap happens in the session). */
export function assertEvaluateShape(expression: string): { ok: true } | { ok: false; reason: string } {
  if (typeof expression !== 'string' || expression.trim().length === 0) {
    return { ok: false, reason: 'evaluate requires a non-empty JavaScript expression or statement block' }
  }
  if (expression.length > EVALUATE_MAX_CHARS) {
    return { ok: false, reason: `evaluate expression exceeds ${EVALUATE_MAX_CHARS} characters` }
  }
  return { ok: true }
}

/** Bounds for `waitFor` timeouts. */
export const WAIT_FOR_MIN_MS = 250
export const WAIT_FOR_MAX_MS = 30_000
export const WAIT_FOR_DEFAULT_MS = 5_000

/** Clamp a wait timeout into the supported window. */
export function clampWaitTimeout(timeoutMs: number): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return WAIT_FOR_DEFAULT_MS
  }
  return Math.min(WAIT_FOR_MAX_MS, Math.max(WAIT_FOR_MIN_MS, Math.trunc(timeoutMs)))
}

/** Bounds for typed text. */
export const TYPE_MAX_CHARS = 5_000

/** Shape-check the text for `type`. */
export function assertTypeText(text: string): { ok: true } | { ok: false; reason: string } {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'type text must be a string' }
  }
  if (text.length === 0) {
    return { ok: false, reason: 'type text is empty; use press("Backspace") for deletions' }
  }
  if (text.length > TYPE_MAX_CHARS) {
    return { ok: false, reason: `type text exceeds ${TYPE_MAX_CHARS} characters` }
  }
  return { ok: true }
}

/**
 * Wrap an evaluate expression for dispatch: an async IIFE the page executes.
 * Statements (`const x = …; return x`) and expressions passed to `return`
 * both work; the contract the agent sees says "return a JSON value".
 */
export function wrapEvaluateExpression(expression: string): string {
  return `(async () => {\n${expression}\n})()`
}

/** Normalize an evaluate result for the JSON-only contract (undefined → null). */
export function normalizeEvaluateResult(value: unknown): unknown {
  if (value === undefined) return null
  return value
}

/**
 * The deterministic fallback `observe` ranking used by engines without a
 * model: score interactive snapshot nodes against the words of the
 * instruction. Not an LLM — an honest, explainable candidate list.
 */
export function rankObserveCandidates(
  nodes: ReadonlyArray<{ ref: number; role: string; name: string; text?: string }>,
  instruction: string
): Array<{ ref: string; description: string }> {
  if (typeof instruction !== 'string' || instruction.trim().length === 0) return []
  const words = Array.from(
    new Set(
      instruction
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3)
    )
  )
  if (words.length === 0) return []
  const scored: Array<{ score: number; entry: { ref: string; description: string } }> = []
  for (const node of nodes) {
    const haystack = `${node.role} ${node.name} ${node.text ?? ''}`.toLowerCase()
    if (haystack.trim().length === 0) continue
    let score = 0
    for (const word of words) {
      if (haystack.includes(word)) score += 1
    }
    if (score === 0) continue
    if (['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'option', 'file'].includes(node.role)) {
      score += 0.5
    }
    const description =
      node.name.length > 0 ? `${node.role} "${clipDetail(node.name)}"` : node.role
    scored.push({ score, entry: { ref: String(node.ref), description } })
  }
  scored.sort((a, b) => b.score - a.score || a.entry.ref.localeCompare(b.entry.ref))
  return scored.slice(0, 10).map((s) => s.entry)
}

/** Maximum characters for an `extract`/`observe` instruction (dispatcher addition). */
export const COMPUTER_INSTRUCTION_MAX_CHARS = 4_000

/** The computer action kinds. */
export type ComputerActionKind =
  | 'navigate'
  | 'click'
  | 'type'
  | 'fill_fields'
  | 'press'
  | 'hover'
  | 'scroll'
  | 'select_option'
  | 'set_checked'
  | 'drag'
  | 'upload_files'
  | 'wait_for'
  | 'evaluate'
  | 'screenshot'
  | 'extract'
  | 'observe'

export const COMPUTER_ACTION_KINDS: readonly ComputerActionKind[] = [
  'navigate',
  'click',
  'type',
  'fill_fields',
  'press',
  'hover',
  'scroll',
  'select_option',
  'set_checked',
  'drag',
  'upload_files',
  'wait_for',
  'evaluate',
  'screenshot',
  'extract',
  'observe'
]

/**
 * A normalized computer action — the output of `validateComputerAction`.
 * Refs are canonical bare integers (`"3"`, never `"[ref=3]"`), key combos
 * are canonical (`Control+Shift+T`), scroll amounts are clamped wheel
 * notches, wait timeouts always carry a clamped `timeoutMs`, and fill
 * fields are merged. This discriminated union is the dispatcher's shape.
 */
export type ComputerAction =
  | { kind: 'navigate'; url: string }
  | { kind: 'click'; ref: string }
  | { kind: 'type'; ref: string; text: string; submit?: boolean }
  | { kind: 'fill_fields'; fields: FillFieldInput[] }
  | { kind: 'press'; key: string; ref?: string }
  | { kind: 'hover'; ref: string }
  | { kind: 'scroll'; direction: 'up' | 'down'; amount: number }
  | { kind: 'select_option'; ref: string; value: string }
  | { kind: 'set_checked'; ref: string; checked: boolean }
  | { kind: 'drag'; fromRef: string; toRef: string }
  | { kind: 'upload_files'; ref: string; paths: string[] }
  | { kind: 'wait_for'; text?: string; selector?: string; timeoutMs: number }
  | { kind: 'evaluate'; expression: string }
  | { kind: 'screenshot' }
  | { kind: 'extract'; instruction: string; schema?: unknown }
  | { kind: 'observe'; instruction: string }

export type ValidateComputerActionResult =
  | { ok: true; action: ComputerAction }
  | { ok: false; reason: string }

/** Kind spellings accepted on input: snake_case IPC names plus engine camelCase. */
const COMPUTER_ACTION_KIND_ALIASES: Readonly<Record<string, ComputerActionKind>> = {
  navigate: 'navigate',
  click: 'click',
  type: 'type',
  fill_fields: 'fill_fields',
  fillFields: 'fill_fields',
  press: 'press',
  hover: 'hover',
  scroll: 'scroll',
  select_option: 'select_option',
  selectOption: 'select_option',
  set_checked: 'set_checked',
  setChecked: 'set_checked',
  drag: 'drag',
  upload_files: 'upload_files',
  uploadFiles: 'upload_files',
  wait_for: 'wait_for',
  waitFor: 'wait_for',
  evaluate: 'evaluate',
  screenshot: 'screenshot',
  extract: 'extract',
  observe: 'observe'
}

function actionFail(reason: string): ValidateComputerActionResult {
  return { ok: false, reason }
}

function readActionRef(
  value: unknown,
  label: string
): { ok: true; ref: string } | { ok: false; reason: string } {
  if (typeof value !== 'string') {
    return { ok: false, reason: `${label} must be a ref string from the latest snapshot` }
  }
  const parsed = validateRefToken(value, label)
  if (!parsed.ok) return parsed
  return { ok: true, ref: String(parsed.ref) }
}

function readInstruction(
  value: unknown,
  kind: 'extract' | 'observe'
): { ok: true; instruction: string } | { ok: false; reason: string } {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { ok: false, reason: `${kind} requires a non-empty instruction string` }
  }
  if (value.length > COMPUTER_INSTRUCTION_MAX_CHARS) {
    return {
      ok: false,
      reason: `${kind} instruction exceeds ${COMPUTER_INSTRUCTION_MAX_CHARS} characters`
    }
  }
  return { ok: true, instruction: value.trim() }
}

/**
 * Validate and normalize one computer action object (pure; no browser, no
 * session). This dispatcher composes the per-method validators.
 *
 * Input: a record whose discriminator is `kind`, `action`, or `type`
 * (snake_case `fill_fields` and camelCase `fillFields`
 * both accepted). Argument aliases: scroll takes
 * `amount`/`notches`/`units`, observe takes `instruction`/`intent`, drag
 * takes `fromRef`/`from` + `toRef`/`to`. Unknown extra fields are ignored.
 * Refuse-don't-guess cases beyond the basic validators: a scroll
 * direction other than `up`/`down`, a drag onto itself, non-boolean
 * `submit`/`checked`, and extract/observe instructions over the cap.
 *
 * `navigate` is shape-checked only here; the SSRF guard (`assertPublicUrl`)
 * belongs to the engine/session layer, out of scope here.
 */
export function validateComputerAction(action: unknown): ValidateComputerActionResult {
  if (!isRecord(action)) {
    return actionFail(
      'computer action must be an object with a kind/action/type discriminator'
    )
  }
  const rawKind = action['kind'] ?? action['action'] ?? action['type']
  if (typeof rawKind !== 'string' || rawKind.trim().length === 0) {
    return actionFail(
      `computer action requires a kind (one of ${COMPUTER_ACTION_KINDS.join('/')})`
    )
  }
  const kind = COMPUTER_ACTION_KIND_ALIASES[rawKind.trim()]
  if (kind === undefined) {
    return actionFail(
      `unknown computer action "${clipDetail(rawKind)}" (supported: ${COMPUTER_ACTION_KINDS.join('/')})`
    )
  }

  switch (kind) {
    case 'navigate': {
      const url = action['url']
      const shape = assertUrlShape(url as string)
      if (!shape.ok) return actionFail(shape.reason)
      return { ok: true, action: { kind, url: (url as string).trim() } }
    }
    case 'click':
    case 'hover': {
      const ref = readActionRef(action['ref'], 'ref')
      if (!ref.ok) return actionFail(ref.reason)
      return { ok: true, action: { kind, ref: ref.ref } }
    }
    case 'type': {
      const ref = readActionRef(action['ref'], 'ref')
      if (!ref.ok) return actionFail(ref.reason)
      const text = action['text']
      const shape = assertTypeText(text as string)
      if (!shape.ok) return actionFail(shape.reason)
      const submit = action['submit']
      if (submit !== undefined && typeof submit !== 'boolean') {
        return actionFail('type submit must be a boolean when given')
      }
      return {
        ok: true,
        action: {
          kind,
          ref: ref.ref,
          text: text as string,
          ...(submit !== undefined ? { submit } : {})
        }
      }
    }
    case 'fill_fields': {
      const merged = mergeFillFields(action['fields'] as Array<{ ref: string; value: string }>)
      if (!merged.ok) return actionFail(merged.reason)
      return { ok: true, action: { kind, fields: merged.fields } }
    }
    case 'press': {
      const key = action['key']
      if (typeof key !== 'string') {
        return actionFail('press key must be a non-empty string (e.g. "Enter", "Control+a")')
      }
      const combo = validateKeyCombo(key)
      if (!combo.ok) return actionFail(combo.reason)
      const normalized: ComputerAction = { kind, key: combo.combo.canonical }
      if (action['ref'] !== undefined) {
        const ref = readActionRef(action['ref'], 'ref')
        if (!ref.ok) return actionFail(ref.reason)
        if (normalized.kind === 'press') normalized.ref = ref.ref
      }
      return { ok: true, action: normalized }
    }
    case 'scroll': {
      const directionRaw = action['direction']
      const direction =
        typeof directionRaw === 'string' ? directionRaw.trim().toLowerCase() : ''
      if (direction !== 'up' && direction !== 'down') {
        return actionFail('scroll direction must be "up" or "down"')
      }
      const amountRaw = action['amount'] ?? action['notches'] ?? action['units']
      if (
        amountRaw !== undefined &&
        (typeof amountRaw !== 'number' || !Number.isFinite(amountRaw))
      ) {
        return actionFail('scroll amount/notches must be a finite number when given')
      }
      const normalized = normalizeScroll(direction, amountRaw as number | undefined)
      return { ok: true, action: { kind, direction, amount: normalized.units } }
    }
    case 'select_option': {
      const ref = readActionRef(action['ref'], 'ref')
      if (!ref.ok) return actionFail(ref.reason)
      const value = action['value']
      if (typeof value !== 'string') {
        return actionFail('select_option value must be a string')
      }
      return { ok: true, action: { kind, ref: ref.ref, value } }
    }
    case 'set_checked': {
      const ref = readActionRef(action['ref'], 'ref')
      if (!ref.ok) return actionFail(ref.reason)
      const checked = action['checked']
      if (typeof checked !== 'boolean') {
        return actionFail('set_checked checked must be a boolean')
      }
      return { ok: true, action: { kind, ref: ref.ref, checked } }
    }
    case 'drag': {
      const fromRef = readActionRef(action['fromRef'] ?? action['from'], 'fromRef')
      if (!fromRef.ok) return actionFail(fromRef.reason)
      const toRef = readActionRef(action['toRef'] ?? action['to'], 'toRef')
      if (!toRef.ok) return actionFail(toRef.reason)
      if (fromRef.ref === toRef.ref) {
        return actionFail('drag fromRef and toRef must be different refs')
      }
      return { ok: true, action: { kind, fromRef: fromRef.ref, toRef: toRef.ref } }
    }
    case 'upload_files': {
      const ref = readActionRef(action['ref'], 'ref')
      if (!ref.ok) return actionFail(ref.reason)
      const paths = action['paths']
      const shape = assertUploadPaths(paths as string[])
      if (!shape.ok) return actionFail(shape.reason)
      return { ok: true, action: { kind, ref: ref.ref, paths: [...(paths as string[])] } }
    }
    case 'wait_for': {
      const textRaw = action['text']
      const selectorRaw = action['selector']
      if (
        textRaw !== undefined &&
        (typeof textRaw !== 'string' || textRaw.trim().length === 0)
      ) {
        return actionFail('wait_for text must be a non-empty string when given')
      }
      if (
        selectorRaw !== undefined &&
        (typeof selectorRaw !== 'string' || selectorRaw.trim().length === 0)
      ) {
        return actionFail('wait_for selector must be a non-empty string when given')
      }
      if (textRaw === undefined && selectorRaw === undefined) {
        return actionFail('wait_for requires text or selector')
      }
      return {
        ok: true,
        action: {
          kind,
          ...(typeof textRaw === 'string' ? { text: textRaw.trim() } : {}),
          ...(typeof selectorRaw === 'string' ? { selector: selectorRaw.trim() } : {}),
          timeoutMs: clampWaitTimeout(action['timeoutMs'] as number)
        }
      }
    }
    case 'evaluate': {
      const expression = action['expression']
      const shape = assertEvaluateShape(expression as string)
      if (!shape.ok) return actionFail(shape.reason)
      return { ok: true, action: { kind, expression: expression as string } }
    }
    case 'screenshot': {
      return { ok: true, action: { kind } }
    }
    case 'extract': {
      const instruction = readInstruction(action['instruction'] ?? action['intent'], 'extract')
      if (!instruction.ok) return actionFail(instruction.reason)
      return {
        ok: true,
        action: {
          kind,
          instruction: instruction.instruction,
          ...('schema' in action ? { schema: action['schema'] } : {})
        }
      }
    }
    case 'observe': {
      const instruction = readInstruction(action['instruction'] ?? action['intent'], 'observe')
      if (!instruction.ok) return actionFail(instruction.reason)
      return { ok: true, action: { kind, instruction: instruction.instruction } }
    }
  }
}
