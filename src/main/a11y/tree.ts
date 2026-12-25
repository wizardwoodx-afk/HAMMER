/**
 * SelfImpulse — unified accessibility-tree operations.
 *
 * Every bridge (AT-SPI, UIA, AX, DOM) contributes elements in the same
 * normalized wire shape from `@shared/contracts` (`A11yElement`). This file
 * owns everything that happens after a bridge has produced raw nodes:
 *
 * - **Ref assignment** (`assignA11yRefs`): bridges emit flat node lists with
 *   their own local keys and parent keys; this function validates the
 *   structure, computes depths and assigns the snapshot-stable, depth-coded
 *   refs (`e12`, `e12_3`, …) the rest of the system addresses elements by.
 * - **Invariants** (`validateA11yTree`): exactly one root, parents precede
 *   children, depth = parent depth + 1, unique bounded refs.
 * - **Queries** (`findByRole`, `findByNamePattern` with safe regex
 *   compilation, `findByStates`, `findByPoint`, `focusableElements`).
 * - **Diffing** (`diffA11yTrees`): added / removed / moved between two
 *   snapshots, keyed by ref + role + name.
 * - **Serialization** (`serializeA11yTree` / `deserializeA11yTree`): a
 *   compact, human-readable indented text form that round-trips exactly.
 * - **Subtree extraction** (`extractSubtree`).
 *
 * Everything here is pure; no I/O, no platform dependency.
 */

import { SelfImpulseError } from '../sovereign-support/contracts'
import type { A11yElement } from '@shared/sovereign'

/** The unified state names an element can carry. */
export type A11yElementState = A11yElement['states'][number]

/** The unified action names an element can expose. */
export type A11yElementAction = A11yElement['actions'][number]

/** Screen bounds in points. */
export interface A11yBounds {
  x: number
  y: number
  w: number
  h: number
}

/** Every state the unified contract knows. */
export const A11Y_STATES: readonly A11yElementState[] = [
  'focusable',
  'focused',
  'editable',
  'checked',
  'selected',
  'disabled',
  'expanded'
]

/** Every action the unified contract knows. */
export const A11Y_ACTIONS: readonly A11yElementAction[] = [
  'click',
  'focus',
  'set_value',
  'select',
  'toggle',
  'scroll',
  'activate'
]

/** Maximum refs assigned in one snapshot (pathological-tree guard). */
export const A11Y_MAX_ELEMENTS = 20000

/** Maximum length a composed ref may reach (contract cap is 64). */
const MAX_REF_LENGTH = 64

// ---------------------------------------------------------------------------
// Raw nodes and ref assignment
// ---------------------------------------------------------------------------

/**
 * A bridge-local node before normalization: `key` is any stable non-empty
 * string the bridge uses for its own nodes (RuntimeId for UIA, object path
 * for AT-SPI, element path for AX, node id for DOM), and `parentKey` links
 * the tree. Exactly one node must have `parentKey === null`.
 */
export interface RawA11yNode {
  /** Bridge-local identity of this node. */
  key: string
  /** Bridge-local identity of the parent node, `null` for the root. */
  parentKey: string | null
  /** Normalized unified role. */
  role: string
  /** Accessible name. */
  name: string
  /** Current value for value widgets. */
  value: string | null
  /** Interactivity states. */
  states: readonly A11yElementState[]
  /** Screen bounds when the platform reports them. */
  bounds: A11yBounds | null
  /** Actions this element exposes. */
  actions: readonly A11yElementAction[]
  /** App / window the element belongs to. */
  application: string
}

/**
 * Normalize a flat raw node list into `A11yElement`s with stable depth-coded
 * refs, in tree order (root first, then depth-first pre-order).
 *
 * Ref scheme: depth 0 and 1 receive flat refs (`e7`); deeper elements are
 * named after their parent with an ordinal suffix (`e7_2`). A composed ref
 * that would exceed the 64-char contract limit falls back to the flat form,
 * which is always unique within a snapshot.
 */
export function assignA11yRefs(nodes: readonly RawA11yNode[]): A11yElement[] {
  if (nodes.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'an a11y tree needs at least one node')
  }
  if (nodes.length > A11Y_MAX_ELEMENTS) {
    throw new SelfImpulseError('INVALID_INPUT', `a11y tree exceeds ${A11Y_MAX_ELEMENTS} nodes`)
  }
  const byKey = new Map<string, { node: RawA11yNode; index: number }>()
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.key.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `a11y node ${i} has an empty key`)
    }
    if (byKey.has(node.key)) {
      throw new SelfImpulseError('INVALID_INPUT', `duplicate a11y node key '${node.key}'`)
    }
    byKey.set(node.key, { node, index: i })
  }
  const roots: string[] = []
  for (const node of nodes) {
    if (node.parentKey === null) {
      roots.push(node.key)
    } else if (!byKey.has(node.parentKey)) {
      throw new SelfImpulseError('INVALID_INPUT', `a11y node '${node.key}' has an unknown parent '${node.parentKey}'`)
    }
  }
  if (roots.length !== 1) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `an a11y tree must have exactly one root, found ${roots.length}`
    )
  }

  const childrenOf = new Map<string, string[]>()
  for (const node of nodes) {
    if (node.parentKey === null) continue
    const list = childrenOf.get(node.parentKey)
    if (list === undefined) childrenOf.set(node.parentKey, [node.key])
    else list.push(node.key)
  }

  // depth-first pre-order walk
  const orderedKeys: string[] = []
  const depthOf = new Map<string, number>()
  const stack: Array<{ key: string; depth: number }> = [{ key: roots[0], depth: 0 }]
  while (stack.length > 0) {
    const top = stack.pop() as { key: string; depth: number }
    orderedKeys.push(top.key)
    depthOf.set(top.key, top.depth)
    const children = childrenOf.get(top.key) ?? []
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ key: children[i], depth: top.depth + 1 })
    }
  }
  if (orderedKeys.length !== nodes.length) {
    // a cycle or a self-parent cannot be linked to the root
    throw new SelfImpulseError('INVALID_INPUT', 'a11y tree contains nodes unreachable from the root (cycle?)')
  }

  const refOf = new Map<string, string>()
  const childOrdinal = new Map<string, number>()
  const elements: A11yElement[] = []
  for (const key of orderedKeys) {
    const info = byKey.get(key) as { node: RawA11yNode; index: number }
    const node = info.node
    const depth = depthOf.get(key) as number
    const parentRef = node.parentKey === null ? null : refOf.get(node.parentKey) ?? null
    if (node.parentKey !== null && parentRef === null) {
      throw new SelfImpulseError('INTERNAL', `parent ref missing for '${key}'`)
    }
    const flatIndex = elements.length + 1
    const flat = `e${flatIndex}`
    let ref = flat
    if (depth >= 2 && parentRef !== null) {
      const nextOrdinal = (childOrdinal.get(parentRef) ?? 0) + 1
      childOrdinal.set(parentRef, nextOrdinal)
      const composed = `${parentRef}_${nextOrdinal}`
      if (composed.length <= MAX_REF_LENGTH && !refOf.has(composed)) ref = composed
    }
    refOf.set(key, ref)
    elements.push({
      ref,
      parent: parentRef,
      role: node.role.length > 0 ? node.role : 'unknown',
      name: node.name.slice(0, 512),
      value: node.value === null ? null : node.value.slice(0, 512),
      states: [...node.states],
      bounds: node.bounds,
      actions: [...node.actions],
      application: node.application.slice(0, 160),
      depth
    })
  }
  return elements
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** The outcome of a structural tree check. */
export interface A11yTreeReport {
  /** True when every invariant holds. */
  ok: boolean
  /** Human-readable invariant violations, empty when `ok`. */
  errors: string[]
}

/**
 * Check the structural invariants of an element list: exactly one root,
 * parents precede children, depth = parent depth + 1, unique bounded refs,
 * valid states/actions.
 */
export function validateA11yTree(elements: readonly A11yElement[]): A11yTreeReport {
  const errors: string[] = []
  const seenRefs = new Set<string>()
  const byRef = new Map<string, A11yElement>()
  let roots = 0
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]
    if (el.ref.length === 0 || el.ref.length > 64) {
      errors.push(`element ${i}: ref '${el.ref}' out of the 1..64 range`)
    }
    if (seenRefs.has(el.ref)) errors.push(`element ${i}: duplicate ref '${el.ref}'`)
    seenRefs.add(el.ref)
    byRef.set(el.ref, el)
    if (el.parent === null) {
      if (el.depth !== 0) errors.push(`root '${el.ref}' must have depth 0, has ${el.depth}`)
      roots++
    } else {
      const parent = byRef.get(el.parent)
      if (parent === undefined) {
        errors.push(`element '${el.ref}' references parent '${el.parent}' before it appears`)
      } else if (el.depth !== parent.depth + 1) {
        errors.push(
          `element '${el.ref}' has depth ${el.depth} but parent depth is ${parent.depth}`
        )
      }
    }
    for (const state of el.states) {
      if (!A11Y_STATES.includes(state)) errors.push(`element '${el.ref}': unknown state '${state}'`)
    }
    for (const action of el.actions) {
      if (!A11Y_ACTIONS.includes(action)) {
        errors.push(`element '${el.ref}': unknown action '${action}'`)
      }
    }
    if (el.bounds !== null && (el.bounds.w < 0 || el.bounds.h < 0)) {
      errors.push(`element '${el.ref}': negative bounds size`)
    }
  }
  if (roots !== 1) errors.push(`expected exactly one root, found ${roots}`)
  return { ok: errors.length === 0, errors }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** All elements whose role matches exactly. */
export function findByRole(elements: readonly A11yElement[], role: string): A11yElement[] {
  return elements.filter((el) => el.role === role)
}

/** Maximum pattern length the safe compiler accepts. */
const MAX_PATTERN_LENGTH = 512

/**
 * Compile a caller-supplied regex source defensively: length-capped,
 * constructor failures map to `INVALID_INPUT` instead of crashing the
 * caller. Catastrophic backtracking cannot be detected statically, so the
 * length cap is the guard.
 */
export function compileNamePattern(source: string, flags = 'i'): RegExp {
  if (source.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'name pattern must not be empty')
  }
  if (source.length > MAX_PATTERN_LENGTH) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `name pattern exceeds ${MAX_PATTERN_LENGTH} characters`
    )
  }
  try {
    return new RegExp(source, flags)
  } catch (e) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `invalid name pattern '${source}': ${e instanceof Error ? e.message : String(e)}`
    )
  }
}

/** All elements whose name matches the compiled pattern. */
export function findByNamePattern(
  elements: readonly A11yElement[],
  pattern: RegExp
): A11yElement[] {
  return elements.filter((el) => pattern.test(el.name))
}

/** All elements carrying every one of the required states. */
export function findByStates(
  elements: readonly A11yElement[],
  states: readonly A11yElementState[]
): A11yElement[] {
  return elements.filter((el) => states.every((s) => el.states.includes(s)))
}

/** All focusable, enabled elements. */
export function focusableElements(elements: readonly A11yElement[]): A11yElement[] {
  return elements.filter(
    (el) => el.states.includes('focusable') && !el.states.includes('disabled')
  )
}

/**
 * The deepest element whose bounds contain the point `(x, y)` (half-open
 * edges), preferring the smallest area on ties; `null` when no bounds match.
 */
export function findByPoint(
  elements: readonly A11yElement[],
  x: number,
  y: number
): A11yElement | null {
  let best: A11yElement | null = null
  let bestArea = Number.POSITIVE_INFINITY
  let bestDepth = -1
  for (const el of elements) {
    const b = el.bounds
    if (b === null) continue
    if (x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h) continue
    const area = b.w * b.h
    if (el.depth > bestDepth || (el.depth === bestDepth && area < bestArea)) {
      best = el
      bestArea = area
      bestDepth = el.depth
    }
  }
  return best
}

/** Look one element up by ref; throws `NOT_FOUND` when absent. */
export function elementByRef(elements: readonly A11yElement[], ref: string): A11yElement {
  const el = elements.find((candidate) => candidate.ref === ref)
  if (el === undefined) {
    throw new SelfImpulseError('NOT_FOUND', `no a11y element with ref '${ref}'`)
  }
  return el
}

/** Direct children of the element with `ref`, in tree order. */
export function childrenOf(elements: readonly A11yElement[], ref: string): A11yElement[] {
  return elements.filter((el) => el.parent === ref)
}

// ---------------------------------------------------------------------------
// Diffing
// ---------------------------------------------------------------------------

/** An element that kept its identity but changed parents between snapshots. */
export interface A11yTreeMove {
  /** The moved element (from the `after` snapshot). */
  element: A11yElement
  /** Its parent ref in the before snapshot. */
  fromParent: string | null
  /** Its parent ref in the after snapshot. */
  toParent: string | null
}

/** The diff between two snapshots. */
export interface A11yTreeDiff {
  /** Elements present only in `after`. */
  added: A11yElement[]
  /** Elements present only in `before`. */
  removed: A11yElement[]
  /** Elements with the same identity but a different parent. */
  moved: A11yTreeMove[]
}

/** The identity key of an element: ref + role + name. */
export function a11yElementKey(el: A11yElement): string {
  return `${el.ref}|${el.role}|${el.name}`
}

/**
 * Diff two snapshots. Identity is (ref, role, name); an element that keeps
 * its identity but changes parent is reported as `moved` rather than
 * removed + added.
 */
export function diffA11yTrees(
  before: readonly A11yElement[],
  after: readonly A11yElement[]
): A11yTreeDiff {
  const beforeByKey = new Map<string, A11yElement>()
  for (const el of before) beforeByKey.set(a11yElementKey(el), el)
  const afterByKey = new Map<string, A11yElement>()
  for (const el of after) afterByKey.set(a11yElementKey(el), el)

  const added: A11yElement[] = []
  const moved: A11yTreeMove[] = []
  for (const el of after) {
    const key = a11yElementKey(el)
    const old = beforeByKey.get(key)
    if (old === undefined) {
      added.push(el)
    } else if (old.parent !== el.parent) {
      moved.push({ element: el, fromParent: old.parent, toParent: el.parent })
    }
  }
  const removed: A11yElement[] = []
  for (const el of before) {
    if (!afterByKey.has(a11yElementKey(el))) removed.push(el)
  }
  return { added, removed, moved }
}

// ---------------------------------------------------------------------------
// Subtree extraction
// ---------------------------------------------------------------------------

/**
 * The element with `ref` plus all of its descendants, in tree order. The
 * slice keeps original parent links (the slice root still references its
 * real parent).
 */
export function extractSubtree(elements: readonly A11yElement[], ref: string): A11yElement[] {
  const start = elements.findIndex((el) => el.ref === ref)
  if (start < 0) {
    throw new SelfImpulseError('NOT_FOUND', `no a11y element with ref '${ref}'`)
  }
  const rootDepth = elements[start].depth
  const out: A11yElement[] = [elements[start]]
  for (let i = start + 1; i < elements.length; i++) {
    if (elements[i].depth > rootDepth) out.push(elements[i])
    else break
  }
  return out
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/** Escape a text field for the serialized line form (`\\` and `"`). */
function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Unescape a text field serialized by {@link escapeText}. */
function unescapeText(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c === '\\' && i + 1 < value.length) {
      out += value[i + 1]
      i++
    } else {
      out += c
    }
  }
  return out
}

/**
 * Serialize an element list to the indented line form agents read:
 *
 * ```text
 * - window "Terminal" [ref=e1]
 *   - text_field "Search" [ref=e1_2] value="query" states=focusable,focused
 * ```
 */
export function serializeA11yTree(elements: readonly A11yElement[]): string {
  const lines: string[] = []
  for (const el of elements) {
    let line = `${'  '.repeat(el.depth)}- ${el.role} "${escapeText(el.name)}" [ref=${el.ref}]`
    if (el.value !== null) line += ` value="${escapeText(el.value)}"`
    if (el.states.length > 0) line += ` states=${el.states.join(',')}`
    if (el.bounds !== null) {
      line += ` bounds=${el.bounds.x},${el.bounds.y},${el.bounds.w},${el.bounds.h}`
    }
    if (el.actions.length > 0) line += ` actions=${el.actions.join(',')}`
    lines.push(line)
  }
  return lines.join('\n')
}

/**
 * Parse the {@link serializeA11yTree} form back into elements. Depth comes
 * from indentation, parents from the nearest shallower line above; value,
 * states, bounds and actions are restored exactly.
 */
export function deserializeA11yTree(text: string): A11yElement[] {
  const elements: A11yElement[] = []
  const lastAtDepth = new Map<number, string>()
  const lineRe =
    /^(\s*)- ([^ ]+) "(.*)" \[ref=([^\]]+)\](?: value="(.*?)")?(?: states=([a-z,]+))?(?: bounds=(-?\d+,-?\d+,\d+,\d+))?(?: actions=([a-z_,]+))?$/
  for (const rawLine of text.split('\n')) {
    if (rawLine.trim().length === 0) continue
    const match = lineRe.exec(rawLine)
    if (match === null) {
      throw new SelfImpulseError('INVALID_INPUT', `unparseable a11y tree line: '${rawLine}'`)
    }
    const indent = match[1].length
    if (indent % 2 !== 0) {
      throw new SelfImpulseError('INVALID_INPUT', `odd indentation on line '${rawLine}'`)
    }
    const depth = indent / 2
    const role = match[2]
    const name = unescapeText(match[3])
    const ref = match[4]
    const value = match[5] === undefined ? null : unescapeText(match[5])
    const states =
      match[6] === undefined ? [] : (match[6].split(',').filter((s) => s.length > 0) as A11yElementState[])
    let bounds: A11yBounds | null = null
    if (match[7] !== undefined) {
      const [x, y, w, h] = match[7].split(',').map((n) => parseInt(n, 10))
      bounds = { x, y, w, h }
    }
    const actions =
      match[8] === undefined ? [] : (match[8].split(',').filter((a) => a.length > 0) as A11yElementAction[])
    let parent: string | null = null
    if (depth > 0) {
      parent = lastAtDepth.get(depth - 1) ?? null
      if (parent === null) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `line '${rawLine}' has depth ${depth} but no shallower line above it`
        )
      }
    }
    elements.push({
      ref,
      parent,
      role,
      name,
      value,
      states,
      bounds,
      actions,
      application: '',
      depth
    })
    lastAtDepth.set(depth, ref)
    for (const d of [...lastAtDepth.keys()]) {
      if (d > depth) lastAtDepth.delete(d)
    }
  }
  if (elements.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'a11y tree text contained no elements')
  }
  return elements
}
