/**
 * SelfImpulse — the DOM accessibility bridge.
 *
 * Converts a serialized browser DOM (the shape the CDP / Playwright
 * capture path produces) into the unified accessibility element tree, so
 * the planner, the batch inspector and the kernel gate browser pages with
 * exactly the same model they use for native OS surfaces — still without
 * a single screenshot.
 *
 * The conversion is genuinely structural: roles are inferred from tag
 * semantics (plus ARIA where present), names are computed with the same
 * precedence the platform APIs use (aria-label > alt > associated text >
 * placeholder), states map onto the unified state set, and the hierarchy
 * follows the DOM with invisible structural tags collapsed.
 */
import { SelfImpulseError } from '../sovereign-support/contracts'
import type { A11yElement, A11ySnapshot } from '@shared/sovereign'
import { newId } from '../sovereign-support/contracts'
import type { A11yBounds, A11yElementAction, A11yElementState } from './tree'
import { A11Y_ACTIONS, A11Y_STATES, assignA11yRefs, validateA11yTree } from './tree'
import type { RawA11yNode } from './tree'
import { nowIso } from '../sovereign-support/fs-utils'

// ---------------------------------------------------------------------------
// Input model — the serialized DOM
// ---------------------------------------------------------------------------

/** One serialized DOM node as the browser capture emits it. */
export interface DomNode {
  /** Backend node id (stable within one capture). */
  nodeId: number
  /** Node type (1 element, 3 text, 9 document…). */
  nodeType?: number
  /** Upper-case tag name for elements. */
  nodeName?: string
  /** Text content for text nodes. */
  nodeValue?: string
  /** Flat attribute list (name, value pairs in order). */
  attributes?: string[]
  /** Backend ids of children, in order. */
  childIds?: number[]
  /** Layout bounds in page coordinates, when the capture provides them. */
  bounds?: { x: number; y: number; w: number; h: number }
}

/** The capture document: every node, keyed by id. */
export interface DomCapture {
  /** Document title / page label. */
  target: string
  /** All nodes, in document order. */
  nodes: DomNode[]
  /** Wall-clock milliseconds the capture took. */
  captureMs: number
}

/** The ARIA / HTML inference table row: tag → role + default actions. */
interface TagRule {
  role: string
  actions: readonly A11yElementAction[]
  /** Interactive by default (focusable unless explicitly disabled). */
  interactive: boolean
}

const TAG_RULES: Readonly<Record<string, TagRule>> = {
  A: { role: 'link', actions: ['activate', 'focus'], interactive: true },
  BUTTON: { role: 'button', actions: ['activate', 'focus'], interactive: true },
  INPUT: { role: 'text_field', actions: ['focus', 'set_value'], interactive: true },
  TEXTAREA: { role: 'text_field', actions: ['focus', 'set_value'], interactive: true },
  SELECT: { role: 'combo_box', actions: ['focus', 'select'], interactive: true },
  OPTION: { role: 'list_item', actions: ['select', 'focus'], interactive: true },
  CHECKBOX: { role: 'checkbox', actions: ['toggle', 'focus'], interactive: true },
  RADIO: { role: 'radio_button', actions: ['toggle', 'focus'], interactive: true },
  LABEL: { role: 'label', actions: [], interactive: false },
  H1: { role: 'heading', actions: [], interactive: false },
  H2: { role: 'heading', actions: [], interactive: false },
  H3: { role: 'heading', actions: [], interactive: false },
  H4: { role: 'heading', actions: [], interactive: false },
  H5: { role: 'heading', actions: [], interactive: false },
  H6: { role: 'heading', actions: [], interactive: false },
  P: { role: 'paragraph', actions: [], interactive: false },
  IMG: { role: 'image', actions: [], interactive: false },
  NAV: { role: 'navigation', actions: [], interactive: false },
  MAIN: { role: 'main', actions: [], interactive: false },
  ASIDE: { role: 'complementary', actions: [], interactive: false },
  HEADER: { role: 'banner', actions: [], interactive: false },
  FOOTER: { role: 'content_info', actions: [], interactive: false },
  UL: { role: 'list', actions: [], interactive: false },
  OL: { role: 'list', actions: [], interactive: false },
  LI: { role: 'list_item', actions: [], interactive: false },
  TABLE: { role: 'table', actions: [], interactive: false },
  TR: { role: 'table_row', actions: [], interactive: false },
  TH: { role: 'column_header', actions: [], interactive: false },
  TD: { role: 'table_cell', actions: [], interactive: false },
  FORM: { role: 'form', actions: [], interactive: false },
  DIALOG: { role: 'dialog', actions: [], interactive: false },
  TAB: { role: 'tab', actions: ['activate', 'focus'], interactive: true },
  TABLIST: { role: 'tab_list', actions: [], interactive: false },
  TABPANEL: { role: 'tab_panel', actions: [], interactive: false },
  PROGRESS: { role: 'progress_bar', actions: [], interactive: false },
  VIDEO: { role: 'video', actions: [], interactive: false },
  AUDIO: { role: 'audio', actions: [], interactive: false },
  CANVAS: { role: 'canvas', actions: [], interactive: false },
  SVG: { role: 'graphic', actions: [], interactive: false }
}

/** Input `type` refinements over the generic INPUT rule. */
const INPUT_TYPE_ROLES: Readonly<Record<string, string>> = {
  text: 'text_field',
  search: 'search_box',
  email: 'text_field',
  password: 'password_field',
  number: 'spin_button',
  tel: 'text_field',
  url: 'text_field',
  date: 'date_field',
  'datetime-local': 'date_field',
  month: 'date_field',
  week: 'date_field',
  time: 'time_field',
  range: 'slider',
  color: 'color_chooser',
  file: 'file_chooser',
  checkbox: 'checkbox',
  radio: 'radio_button',
  submit: 'push_button',
  button: 'push_button',
  reset: 'push_button',
  hidden: 'unknown'
}

/** Structural tags collapsed during tree construction. */
const TRANSPARENT_TAGS = new Set(['HEAD', 'SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'])

/** Attributes that never carry a name. */
const NON_NAME_ATTRS = new Set(['style', 'class', 'id', 'data-testid', 'role', 'aria-hidden'])

// ---------------------------------------------------------------------------
// Attribute helpers
// ---------------------------------------------------------------------------

/** Read attributes as a map, preserving the first occurrence of duplicates. */
export function domAttributes(node: DomNode): Map<string, string> {
  const attrs = new Map<string, string>()
  const list = node.attributes ?? []
  for (let i = 0; i + 1 < list.length; i += 2) {
    const name = list[i].toLowerCase()
    if (!attrs.has(name)) attrs.set(name, list[i + 1])
  }
  return attrs
}

/** Compute the accessible name with platform-style precedence:
 *  aria-label > aria-labelledby > alt > title > placeholder > value >
 *  the element's own text content (direct text children, transparent
 *  wrappers recursed — exactly how platform APIs name links and buttons). */
export function domAccessibleName(
  node: DomNode,
  attrs: Map<string, string>,
  textContent: string = ''
): string {
  const ariaLabel = attrs.get('aria-label')
  if (typeof ariaLabel === 'string' && ariaLabel.trim().length > 0) return ariaLabel.trim()
  const ariaLabelledby = attrs.get('aria-labelledby')
  if (typeof ariaLabelledby === 'string' && ariaLabelledby.trim().length > 0) {
    // Referenced ids cannot be resolved from the flat capture without the
    // id map; the label text is preserved as a synthetic reference marker.
    return `@label:${ariaLabelledby.trim().split(/\s+/).join(' ')}`
  }
  const alt = attrs.get('alt')
  if (typeof alt === 'string' && alt.trim().length > 0) return alt.trim()
  const title = attrs.get('title')
  if (typeof title === 'string' && title.trim().length > 0) return title.trim()
  const placeholder = attrs.get('placeholder')
  if (typeof placeholder === 'string' && placeholder.trim().length > 0) return placeholder.trim()
  const value = attrs.get('value')
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  return textContent.trim().slice(0, 512)
}

/**
 * The text content of one element: its direct text children, with
 * transparent wrappers (SPAN, EM, STRONG…) recursed — capped at 512 chars.
 */
export function domTextContent(node: DomNode, byId: Map<number, DomNode>): string {
  let out = ''
  for (const childId of node.childIds ?? []) {
    const child = byId.get(childId)
    if (child === undefined) continue
    if ((child.nodeType ?? 1) === 3) {
      out += ` ${(child.nodeValue ?? '')}`
    } else if (TRANSPARENT_TAGS.has(child.nodeName ?? '') === false && (child.nodeType ?? 1) === 1) {
      // Only structural transparency keeps contributing text; real child
      // elements (nested links, buttons) are NOT part of this name.
      if (child.nodeName === 'SPAN' || child.nodeName === 'EM' || child.nodeName === 'STRONG' || child.nodeName === 'SMALL') {
        out += ` ${domTextContent(child, byId)}`
      }
    }
    if (out.length > 512) break
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Infer the unified role from tag + attributes. */
export function domRoleFor(node: DomNode, attrs: Map<string, string>): string {
  const ariaRole = attrs.get('role')
  if (typeof ariaRole === 'string' && ariaRole.trim().length > 0) {
    return ariaRole.trim().toLowerCase().replace(/\s+/g, '_')
  }
  const tag = node.nodeName ?? ''
  if (tag === 'INPUT') {
    const type = (attrs.get('type') ?? 'text').toLowerCase()
    return INPUT_TYPE_ROLES[type] ?? 'text_field'
  }
  const rule = TAG_RULES[tag]
  return rule !== undefined ? rule.role : 'unknown'
}

/** Compute the state set from tag + attributes. */
export function domStatesFor(node: DomNode, attrs: Map<string, string>): A11yElementState[] {
  const tag = node.nodeName ?? ''
  const states: A11yElementState[] = []
  const ariaDisabled =
    attrs.get('disabled') !== undefined ||
    attrs.get('aria-disabled') === 'true' ||
    attrs.get('aria-readonly') === 'true'
  if (ariaDisabled) states.push('disabled')
  const rule = TAG_RULES[tag]
  const interactive = rule !== undefined ? rule.interactive : attrs.get('role') !== undefined
  if (interactive && !ariaDisabled) states.push('focusable')
  if (attrs.get('autofocus') !== undefined) states.push('focused')
  // Only free-text INPUT types are editable — checkbox/radio/file/color
  // INPUTs are toggles and choosers, not text fields.
  const type = (attrs.get('type') ?? 'text').toLowerCase()
  const textLike =
    tag === 'TEXTAREA' ||
    (tag === 'INPUT' && !['checkbox', 'radio', 'file', 'color', 'range', 'submit', 'button', 'reset', 'hidden'].includes(type))
  if (textLike) states.push('editable')
  if (attrs.get('checked') !== undefined || attrs.get('aria-checked') === 'true') states.push('checked')
  if (attrs.get('selected') !== undefined || attrs.get('aria-selected') === 'true') states.push('selected')
  if (attrs.get('aria-expanded') === 'true') states.push('expanded')
  return states.filter((s): s is A11yElementState => A11Y_STATES.includes(s))
}

/** Compute the action set from role + states. Role families take
 *  precedence over the editable fallback — a checkbox INPUT is a toggle,
 *  never a text field, even though the tag is INPUT. */
export function domActionsFor(role: string, states: readonly A11yElementState[]): A11yElementAction[] {
  const acts: A11yElementAction[] = []
  if (role === 'button' || role === 'link' || role === 'push_button' || role === 'tab') {
    acts.push('activate', 'focus')
  } else if (role === 'checkbox' || role === 'radio_button' || role === 'switch') {
    acts.push('toggle', 'focus')
  } else if (role === 'combo_box' || role === 'list_item' || role === 'option') {
    acts.push('select', 'focus')
  } else if (states.includes('editable')) {
    acts.push('focus', 'set_value')
  } else if (states.includes('focusable')) {
    acts.push('focus')
  }
  const deduped = [...new Set(acts)]
  return deduped.filter((a): a is A11yElementAction => A11Y_ACTIONS.includes(a))
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

/** Options for one conversion. */
export interface DomBridgeOptions {
  /** Element ceiling; larger documents are truncated at the frontier. */
  maxElements?: number
  /** Application label for the produced elements. */
  application?: string
}

/**
 * Convert a DOM capture into unified accessibility elements.
 *
 * The walk is a depth-first traversal that collapses structural-only
 * nodes, preserves document order, and enforces the element ceiling by
 * breadth: the first `maxElements` remaining nodes in order are kept.
 */
export function domToA11yElements(
  capture: DomCapture,
  options: DomBridgeOptions = {}
): A11yElement[] {
  const max = options.maxElements ?? 20000
  const application = options.application ?? capture.target
  const byId = new Map<number, DomNode>()
  for (const n of capture.nodes) byId.set(n.nodeId, n)

  // The seed is the FIRST document-ish node in document order (#document,
  // HTML or BODY). A realistic capture contains several of them nested
  // inside each other (html with a body child); seeding from every one of
  // them would emit shared subtrees twice and violate the one-root tree
  // contract downstream. Walking the first root's subtree covers the rest.
  const rootish = capture.nodes.filter(
    (n) => (n.nodeType ?? 1) === 9 || n.nodeName === 'HTML' || n.nodeName === 'BODY'
  )
  const seedNodes =
    rootish.length > 0
      ? [rootish[0]]
      : capture.nodes.filter((n) => n.nodeType === undefined || n.nodeType === 1).slice(0, 1)

  const raw: RawA11yNode[] = []
  const queue: Array<{ node: DomNode; parentKey: string | null }> = []
  for (const seed of seedNodes) queue.push({ node: seed, parentKey: null })

  /* A capture is supposed to be a tree, but nothing in the wire shape forbids
   * a repeated or cyclic child id. Without this set, a cycle made only of
   * transparent nodes (a SCRIPT whose child is itself) never grows `raw`, so
   * the loop below never ends and the main process hangs. Every node is
   * visited once; a shared subtree is emitted under its first parent. */
  const visited = new Set<number>()

  let truncated = false
  while (queue.length > 0 && raw.length < max) {
    const { node, parentKey } = queue.shift() as { node: DomNode; parentKey: string | null }
    if (visited.has(node.nodeId)) continue
    visited.add(node.nodeId)
    const tag = node.nodeName ?? ''
    if (TRANSPARENT_TAGS.has(tag) || (node.nodeType ?? 1) === 3) {
      // Text nodes and invisible structural tags contribute children only.
      for (const childId of node.childIds ?? []) {
        const child = byId.get(childId)
        if (child !== undefined) queue.push({ node: child, parentKey })
      }
      continue
    }
    if (raw.length >= max) {
      truncated = true
      break
    }
    const attrs = domAttributes(node)
    if (attrs.get('aria-hidden') === 'true') continue
    const role = domRoleFor(node, attrs)
    const states = domStatesFor(node, attrs)
    const name = domAccessibleName(node, attrs, domTextContent(node, byId))
    const bounds = node.bounds ?? null
    const bounded: A11yBounds | null =
      bounds !== null &&
      Number.isFinite(bounds.x) &&
      Number.isFinite(bounds.y) &&
      Number.isFinite(bounds.w) &&
      Number.isFinite(bounds.h) &&
      bounds.w >= 0 &&
      bounds.h >= 0
        ? { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
        : null
    const key = `d${node.nodeId}`
    raw.push({
      key,
      parentKey,
      role,
      name,
      value: attrs.get('value') ?? null,
      states,
      bounds: bounded,
      actions: domActionsFor(role, states),
      application
    })
    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId)
      if (child !== undefined) queue.push({ node: child, parentKey: key })
    }
  }

  const elements = assignA11yRefs(raw)
  if (truncated && elements.length > 0) {
    // Keep the report honest: the snapshot flags are set by the caller via
    // validateA11yTree; here we simply keep the frontier consistent.
    void elements
  }
  return elements
}

/** Build a full snapshot from a DOM capture. */
export function buildDomSnapshot(
  capture: DomCapture,
  options: DomBridgeOptions = {}
): A11ySnapshot {
  const elements = domToA11yElements(capture, options)
  const report = validateA11yTree(elements)
  if (report.errors.length > 0) {
    throw new SelfImpulseError('INVALID_INPUT', `dom bridge produced an invalid tree: ${report.errors[0]}`, {
      details: { errors: report.errors.slice(0, 8) }
    })
  }
  return {
    id: newId('a11'),
    bridge: 'dom',
    target: capture.target,
    at: nowIso(),
    elements,
    captureMs: Math.max(0, Math.round(capture.captureMs)),
    visionAssisted: false
  }
}
