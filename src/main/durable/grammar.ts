/**
 * SelfImpulse — grammar-constrained tool calling.
 *
 * A model proposing a tool call is a model generating JSON, and generated
 * JSON is a suggestion, not a fact. Before any tool executes, its
 * arguments are validated against the tool's *grammar* — a compiled,
 * JSON-Schema-like descriptor (type, required, enum, pattern, items,
 * properties, additionalProperties, minItems/maxItems, min/max). The
 * verdict is a first-class record:
 *
 * - `passed` — the call parsed against the grammar.
 * - `issues` — structural failures with JSON-pointer-style paths
 *   (`/address/zip`) and the rule that failed (`type`, `required`, `enum`,
 *   `pattern`, `arity`, `unknown`).
 * - `coercions` — safe repairs applied to near-miss calls. Exactly two
 *   classes are ever applied, and both are always *reported*, never
 *   silent: lossless string→number (`"42"` → `42`, only when the
 *   round-trip `String(Number(s)) === s` holds) and single-element array
 *   unwrap (`[x]` → `x` when the grammar expects the element's type).
 *
 * Coercions do not fail a verdict — a call that needed `"42"` → `42` is
 * accepted with the coercion on the record. Everything else (wrong type
 * after coercion, missing required fields, off-enum values, pattern
 * misses, out-of-range numbers, wrong array cardinality, unexpected
 * properties, unknown tools) fails with the exact path and rule.
 *
 * `compileGrammar` validates the descriptor itself (compilable regex,
 * required names present in `properties`, min ≤ max, items only on arrays,
 * and so on), so a broken tool definition fails at registration, never at
 * a live model call.
 *
 * Public surface: `GrammarParam`, `ToolDescriptor`, `ToolGrammar`,
 * `compileGrammar`, `GrammarValidator`, `GrammarIssue`.
 */
import { SelfImpulseError, newId } from '../sovereign-support/contracts'
import type { GrammarVerdict, GrammarVerdictId } from '@shared/sovereign'
import { assertNonEmptyString, isRecord } from '../sovereign-support/fs-utils'

// ---------------------------------------------------------------------------
// Descriptors
// ---------------------------------------------------------------------------

/** The value types a grammar node can constrain. */
export type GrammarValueType = 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'object' | 'array'

/** A JSON-Schema-like constraint node of a tool grammar. */
export interface GrammarParam {
  type: GrammarValueType
  /** Human description (documentation only). */
  description?: string
  /** `object`: property names that must be present. */
  required?: string[]
  /** Allowed values for scalar nodes. */
  enum?: Array<string | number | boolean | null>
  /** `string`: unanchored regex the value must match (JSON-Schema semantics). */
  pattern?: string
  /** `array`: the element grammar. */
  items?: GrammarParam
  /** `object`: per-property grammars. */
  properties?: Record<string, GrammarParam>
  /** `object`: `false` forbids unknown properties; a node validates them. */
  additionalProperties?: boolean | GrammarParam
  /** `array`: minimum element count. */
  minItems?: number
  /** `array`: maximum element count. */
  maxItems?: number
  /** `number`/`integer`: minimum value. */
  min?: number
  /** `number`/`integer`: maximum value. */
  max?: number
}

/** A tool definition: name plus the root (object) grammar of its args. */
export interface ToolDescriptor {
  name: string
  description?: string
  params: GrammarParam
}

/** One structural issue found while validating a call. */
export interface GrammarIssue {
  /** JSON-pointer-style path; `/` is the root, `/list/0/x` digs in. */
  path: string
  message: string
  rule: 'type' | 'required' | 'enum' | 'pattern' | 'arity' | 'unknown'
}

/** One safe coercion that was applied (always reported). */
export interface GrammarCoercion {
  from: string
  to: string
}

// ---------------------------------------------------------------------------
// Compiled form
// ---------------------------------------------------------------------------

/** A compiled grammar node: descriptor checks resolved into fast structures. */
interface CompiledNode {
  type: GrammarValueType
  required: ReadonlySet<string>
  properties: Map<string, CompiledNode>
  /** `false` = unknown properties forbidden; `null` = anything allowed. */
  additionalProperties: CompiledNode | null | false | true
  items: CompiledNode | null
  pattern: RegExp | null
  enumValues: ReadonlyArray<string | number | boolean | null> | null
  enumKeys: Set<string> | null
  min: number | null
  max: number | null
  minItems: number | null
  maxItems: number | null
}

/** A compiled tool grammar, ready to validate calls in one pass. */
export interface ToolGrammar {
  readonly name: string
  readonly description: string | null
  readonly root: CompiledNode
  /** SHA-agnostic structural summary used in error messages. */
  readonly nodeCount: number
}

const VALUE_TYPES: readonly GrammarValueType[] = ['string', 'number', 'integer', 'boolean', 'null', 'object', 'array']

/** Type guard: a non-empty array of scalar (enum-eligible) values. */
function isScalarArray(value: unknown): value is Array<string | number | boolean | null> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (v): v is string | number | boolean | null =>
        v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    )
  )
}

/** Type guard: a non-empty array of non-empty strings. */
function isNonEmptyStringArray(value: unknown): value is Array<string> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((v): v is string => typeof v === 'string' && v.length > 0)
  )
}

/** Compile one descriptor node; `depth` guards against runaway nesting. */
function compileNode(param: unknown, label: string, depth: number): CompiledNode {
  if (depth > 32) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}: grammar nesting exceeds 32 levels`)
  }
  if (!isRecord(param)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a plain object`)
  }
  if (typeof param.type !== 'string' || !VALUE_TYPES.includes(param.type as GrammarValueType)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.type must be one of ${VALUE_TYPES.join(', ')}`)
  }
  const type = param.type as GrammarValueType
  const node: CompiledNode = {
    type,
    required: new Set<string>(),
    properties: new Map<string, CompiledNode>(),
    additionalProperties: true,
    items: null,
    pattern: null,
    enumValues: null,
    enumKeys: null,
    min: null,
    max: null,
    minItems: null,
    maxItems: null
  }
  const description = param.description
  if (description !== undefined && typeof description !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.description must be a string`)
  }
  const enumRaw: unknown = param.enum
  if (enumRaw !== undefined) {
    if (type !== 'string' && type !== 'number' && type !== 'integer' && type !== 'null' && type !== 'boolean') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.enum is only valid on scalar grammars`)
    }
    if (!isScalarArray(enumRaw)) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.enum must be a non-empty array of scalars`)
    }
    node.enumValues = enumRaw
    node.enumKeys = new Set(enumRaw.map((v) => enumKey(v)))
  }
  const patternRaw = param.pattern
  if (patternRaw !== undefined) {
    if (type !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.pattern is only valid on string grammars`)
    }
    if (typeof patternRaw !== 'string' || patternRaw.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.pattern must be a non-empty regex source`)
    }
    try {
      node.pattern = new RegExp(patternRaw, 'u')
    } catch (e) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.pattern is not a valid regular expression: ${String(e)}`)
    }
  }
  const minRaw = param.min
  if (minRaw !== undefined) {
    if (type !== 'number' && type !== 'integer') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.min is only valid on number grammars`)
    }
    if (typeof minRaw !== 'number' || !Number.isFinite(minRaw)) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.min must be a finite number`)
    }
    node.min = minRaw
  }
  const maxRaw = param.max
  if (maxRaw !== undefined) {
    if (type !== 'number' && type !== 'integer') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.max is only valid on number grammars`)
    }
    if (typeof maxRaw !== 'number' || !Number.isFinite(maxRaw)) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.max must be a finite number`)
    }
    node.max = maxRaw
  }
  if (node.min !== null && node.max !== null && node.min > node.max) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}: min ${node.min} is greater than max ${node.max}`)
  }
  const minItemsRaw = param.minItems
  if (minItemsRaw !== undefined) {
    if (type !== 'array') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.minItems is only valid on array grammars`)
    }
    if (typeof minItemsRaw !== 'number' || !Number.isInteger(minItemsRaw) || minItemsRaw < 0) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.minItems must be a non-negative integer`)
    }
    node.minItems = minItemsRaw
  }
  const maxItemsRaw = param.maxItems
  if (maxItemsRaw !== undefined) {
    if (type !== 'array') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.maxItems is only valid on array grammars`)
    }
    if (typeof maxItemsRaw !== 'number' || !Number.isInteger(maxItemsRaw) || maxItemsRaw < 0) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.maxItems must be a non-negative integer`)
    }
    node.maxItems = maxItemsRaw
  }
  if (node.minItems !== null && node.maxItems !== null && node.minItems > node.maxItems) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}: minItems ${node.minItems} is greater than maxItems ${node.maxItems}`)
  }
  const requiredRaw: unknown = param.required
  if (requiredRaw !== undefined) {
    if (!isNonEmptyStringArray(requiredRaw)) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.required must be an array of non-empty strings`)
    }
    node.required = new Set<string>(requiredRaw)
  }
  const propertiesRaw: unknown = param.properties
  if (propertiesRaw !== undefined) {
    if (type !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.properties is only valid on object grammars`)
    }
    if (!isRecord(propertiesRaw)) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.properties must be a plain object`)
    }
    for (const [key, child] of Object.entries(propertiesRaw)) {
      node.properties.set(key, compileNode(child, `${label}.properties.${key}`, depth + 1))
    }
  }
  for (const requiredName of node.required) {
    if (!node.properties.has(requiredName)) {
      throw new SelfImpulseError('INVALID_INPUT', `${label}: required property "${requiredName}" has no grammar in properties`)
    }
  }
  if (param.additionalProperties !== undefined) {
    if (type !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.additionalProperties is only valid on object grammars`)
    }
    if (param.additionalProperties === false) {
      node.additionalProperties = false
    } else if (param.additionalProperties === true) {
      node.additionalProperties = true
    } else {
      node.additionalProperties = compileNode(param.additionalProperties, `${label}.additionalProperties`, depth + 1)
    }
  }
  if (param.items !== undefined) {
    if (type !== 'array') {
      throw new SelfImpulseError('INVALID_INPUT', `${label}.items is only valid on array grammars`)
    }
    node.items = compileNode(param.items, `${label}.items`, depth + 1)
  }
  if (type === 'array' && node.items === null) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}: array grammars must declare items`)
  }
  return node
}

/** Stable key of an enum entry (type-tagged so `1` and `'1'` differ). */
function enumKey(value: string | number | boolean | null): string {
  if (value === null) return 'null'
  return `${typeof value}:${String(value)}`
}

/**
 * Compile a tool descriptor into a `ToolGrammar`. Validates the descriptor
 * itself — root must be an `object` grammar, patterns must compile,
 * required names must exist, bounds must be ordered, `items`/`properties`
 * must sit on the right types — throwing `INVALID_INPUT` on any defect so
 * a broken tool definition never reaches a live model call.
 */
export function compileGrammar(descriptor: ToolDescriptor): ToolGrammar {
  if (!isRecord(descriptor)) {
    throw new SelfImpulseError('INVALID_INPUT', 'tool descriptor must be a plain object')
  }
  const name = assertNonEmptyString(descriptor.name, 'descriptor.name', 128)
  if (descriptor.description !== undefined && typeof descriptor.description !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'descriptor.description must be a string')
  }
  const root = compileNode(descriptor.params, `tool ${name} params`, 0)
  if (root.type !== 'object') {
    throw new SelfImpulseError('INVALID_INPUT', `tool ${name} params must be an object grammar (got ${root.type})`)
  }
  return {
    name,
    description: descriptor.description ?? null,
    root,
    nodeCount: countNodes(root)
  }
}

/** Type guard: a compiled additionalProperties node (vs true/false/null). */
function isCompiledNode(value: CompiledNode | boolean | null): value is CompiledNode {
  return typeof value === 'object' && value !== null
}

/** Recursively count compiled nodes (for diagnostics). */
function countNodes(node: CompiledNode): number {
  let count = 1
  for (const child of node.properties.values()) count += countNodes(child)
  if (node.items !== null) count += countNodes(node.items)
  if (isCompiledNode(node.additionalProperties)) {
    count += countNodes(node.additionalProperties)
  }
  return count
}

// ---------------------------------------------------------------------------
// Validation walk
// ---------------------------------------------------------------------------

/** The result of a repair walk: verdict plus the coerced value. */
export interface GrammarRepairResult {
  verdict: GrammarVerdict
  /** The value with all safe coercions applied (the original when none). */
  value: unknown
}

/**
 * Validate (and repair) `value` against a compiled node. `path` is the
 * JSON-pointer prefix, `issues` and `coercions` are accumulated in place.
 * Returns the coerced value.
 */
function walk(
  node: CompiledNode,
  value: unknown,
  path: string,
  issues: GrammarIssue[],
  coercions: GrammarCoercion[],
  depth: number
): unknown {
  if (depth > 32) {
    issues.push({ path, message: 'value nesting exceeds 32 levels', rule: 'arity' })
    return value
  }
  let current = value
  // Coercion 1: single-element array unwrap when the element fits the
  // expected scalar/grammar type. Runs before the string→number coercion
  // so a wrapped near-miss (['5'] for a number grammar) repairs in one
  // pass: unwrap the array, then convert the lossless string.
  if (Array.isArray(current) && current.length === 1 && node.type !== 'array') {
    const element = current[0]
    const fits =
      (node.type === 'string' && typeof element === 'string') ||
      ((node.type === 'number' || node.type === 'integer') &&
        (typeof element === 'number' || (typeof element === 'string' && isLosslessNumericString(element)))) ||
      (node.type === 'boolean' && typeof element === 'boolean') ||
      (node.type === 'null' && element === null) ||
      (node.type === 'object' && isRecord(element))
    if (fits) {
      current = element
      coercions.push({ from: 'array', to: node.type })
    }
  }
  // Coercion 2: lossless string → number (also covers integer grammars).
  if (
    (node.type === 'number' || node.type === 'integer') &&
    typeof current === 'string' &&
    isLosslessNumericString(current)
  ) {
    const parsed = Number(current)
    current = parsed
    coercions.push({ from: 'string', to: node.type === 'integer' ? 'integer' : 'number' })
  }
  switch (node.type) {
    case 'string':
      if (typeof current !== 'string') {
        issues.push({ path, message: `expected string, got ${typeName(current)}`, rule: 'type' })
        return current
      }
      if (node.pattern !== null && !node.pattern.test(current)) {
        issues.push({ path, message: `value "${current}" does not match pattern ${node.pattern.source}`, rule: 'pattern' })
      }
      break
    case 'number':
    case 'integer': {
      if (typeof current !== 'number' || !Number.isFinite(current)) {
        issues.push({ path, message: `expected ${node.type}, got ${typeName(current)}`, rule: 'type' })
        return current
      }
      if (node.type === 'integer' && !Number.isInteger(current)) {
        issues.push({ path, message: `expected integer, got non-integer ${current}`, rule: 'type' })
        return current
      }
      if (node.min !== null && current < node.min) {
        issues.push({ path, message: `value ${current} is below the minimum ${node.min}`, rule: 'arity' })
      }
      if (node.max !== null && current > node.max) {
        issues.push({ path, message: `value ${current} is above the maximum ${node.max}`, rule: 'arity' })
      }
      break
    }
    case 'boolean':
      if (typeof current !== 'boolean') {
        issues.push({ path, message: `expected boolean, got ${typeName(current)}`, rule: 'type' })
      }
      break
    case 'null':
      if (current !== null) {
        issues.push({ path, message: `expected null, got ${typeName(current)}`, rule: 'type' })
      }
      break
    case 'object': {
      if (!isRecord(current)) {
        issues.push({ path, message: `expected object, got ${typeName(current)}`, rule: 'type' })
        return current
      }
      for (const requiredName of node.required) {
        if (!(requiredName in current)) {
          issues.push({ path, message: `missing required property "${requiredName}"`, rule: 'required' })
        }
      }
      const rebuilt: Record<string, unknown> = {}
      for (const [key, childValue] of Object.entries(current)) {
        const childPath = `${path}/${key}`
        const childNode = node.properties.get(key)
        if (childNode !== undefined) {
          rebuilt[key] = walk(childNode, childValue, childPath, issues, coercions, depth + 1)
          continue
        }
        if (node.additionalProperties === false) {
          issues.push({ path: childPath, message: `unexpected property "${key}" (additionalProperties: false)`, rule: 'type' })
          continue
        }
        if (isCompiledNode(node.additionalProperties)) {
          rebuilt[key] = walk(node.additionalProperties, childValue, childPath, issues, coercions, depth + 1)
        } else {
          rebuilt[key] = childValue
        }
      }
      current = rebuilt
      break
    }
    case 'array': {
      if (!Array.isArray(current)) {
        issues.push({ path, message: `expected array, got ${typeName(current)}`, rule: 'type' })
        return current
      }
      if (node.minItems !== null && current.length < node.minItems) {
        issues.push({ path, message: `array has ${current.length} item(s), minimum is ${node.minItems}`, rule: 'arity' })
      }
      if (node.maxItems !== null && current.length > node.maxItems) {
        issues.push({ path, message: `array has ${current.length} item(s), maximum is ${node.maxItems}`, rule: 'arity' })
      }
      const itemsNode = node.items
      if (itemsNode !== null) {
        const rebuiltItems: unknown[] = []
        for (let i = 0; i < current.length; i++) {
          rebuiltItems.push(walk(itemsNode, current[i], `${path}/${i}`, issues, coercions, depth + 1))
        }
        current = rebuiltItems
      }
      break
    }
  }
  if (node.enumValues !== null && node.enumKeys !== null && (typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean' || current === null)) {
    if (!node.enumKeys.has(enumKey(current))) {
      issues.push({
        path,
        message: `value ${String(current)} is not one of the allowed values (${node.enumValues.map((v) => String(v)).join(', ')})`,
        rule: 'enum'
      })
    }
  }
  return current
}

/** Human name of a runtime value's type. */
function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * True when `text` converts to a number and back without any change —
 * the definition of a *lossless* string→number coercion. `"42"`,
 * `"-3.5"` and `"0"` qualify; `"4.0"`, `" 42"`, `"1e3"`, `""`, `"Infinity"`
 * and `"0x10"` do not (they either lose information or smuggle format).
 */
export function isLosslessNumericString(text: string): boolean {
  if (text.length === 0) return false
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) return false
  return String(parsed) === text
}

// ---------------------------------------------------------------------------
// Validator
// ---------------------------------------------------------------------------

/**
 * The registry of compiled tool grammars. Register every tool once at
 * startup (`register`), then validate each proposed model call with
 * `validate` (verdict only) or `repair` (verdict + coerced arguments).
 * Unknown tools fail with rule `'unknown'` — a model hallucinating a tool
 * name is a structural failure, not a runtime one.
 */
export class GrammarValidator {
  private readonly grammars: Map<string, ToolGrammar>

  constructor() {
    this.grammars = new Map<string, ToolGrammar>()
  }

  /** Compile and register a tool descriptor. Re-registering the same name
   *  with an identical definition is an idempotent no-op; a different
   *  definition throws `CONFLICT`. Returns the compiled grammar. */
  register(descriptor: ToolDescriptor): ToolGrammar {
    const grammar = compileGrammar(descriptor)
    const existing = this.grammars.get(grammar.name)
    if (existing !== undefined) {
      if (JSON.stringify(descriptorOf(existing)) === JSON.stringify(descriptorOf(grammar))) {
        return existing
      }
      throw new SelfImpulseError('CONFLICT', `tool grammar "${grammar.name}" is already registered with a different definition`)
    }
    this.grammars.set(grammar.name, grammar)
    return grammar
  }

  /** Whether a tool name has a registered grammar. */
  has(toolName: string): boolean {
    return this.grammars.has(toolName)
  }

  /** The registered grammar of a tool, or `null`. */
  grammarFor(toolName: string): ToolGrammar | null {
    return this.grammars.get(toolName) ?? null
  }

  /** Every registered tool name. */
  toolNames(): string[] {
    return [...this.grammars.keys()]
  }

  /** Validate a proposed call and return only the verdict. */
  validate(toolName: string, args: unknown): GrammarVerdict {
    return this.repair(toolName, args).verdict
  }

  /**
   * Validate a proposed call and return the verdict plus the repaired
   * arguments (safe coercions applied). The verdict's `coercions` list
   * reports every repair that was applied — nothing is ever silent.
   */
  repair(toolName: string, args: unknown): GrammarRepairResult {
    const grammar = this.grammars.get(toolName)
    if (grammar === undefined) {
      return {
        verdict: {
          id: newId<GrammarVerdictId>('grm'),
          at: new Date().toISOString(),
          tool: toolName,
          passed: false,
          issues: [{ path: '/', message: `unknown tool "${toolName}" (no registered grammar)`, rule: 'unknown' }],
          coercions: []
        },
        value: args
      }
    }
    const issues: GrammarIssue[] = []
    const coercions: GrammarCoercion[] = []
    const value = walk(grammar.root, args, '', issues, coercions, 0)
    return {
      verdict: {
        id: newId<GrammarVerdictId>('grm'),
        at: new Date().toISOString(),
        tool: toolName,
        passed: issues.length === 0,
        // The walk tracks the root as '' internally; the wire contract says
        // the root path is '/', so normalize before the verdict leaves.
        issues: issues.map((issue) => ({ ...issue, path: issue.path === '' ? '/' : issue.path })),
        coercions: coercions.map((coercion) => ({ ...coercion }))
      },
      value
    }
  }
}

/**
 * Best-effort descriptor of a compiled grammar, for conflict comparison
 * at registration time. Compiles the compiled node back into comparable
 * descriptor JSON.
 */
function descriptorOf(grammar: ToolGrammar): Record<string, unknown> {
  return {
    name: grammar.name,
    description: grammar.description,
    params: nodeDescriptor(grammar.root)
  }
}

/** Convert a compiled node back to comparable descriptor form. */
function nodeDescriptor(node: CompiledNode): Record<string, unknown> {
  const out: Record<string, unknown> = { type: node.type }
  if (node.required.size > 0) out.required = [...node.required].sort()
  if (node.enumValues !== null) out.enum = [...node.enumValues]
  if (node.pattern !== null) out.pattern = node.pattern.source
  if (node.min !== null) out.min = node.min
  if (node.max !== null) out.max = node.max
  if (node.minItems !== null) out.minItems = node.minItems
  if (node.maxItems !== null) out.maxItems = node.maxItems
  if (node.items !== null) out.items = nodeDescriptor(node.items)
  if (node.properties.size > 0) {
    const properties: Record<string, unknown> = {}
    for (const key of [...node.properties.keys()].sort()) {
      const child = node.properties.get(key)
      if (child !== undefined) properties[key] = nodeDescriptor(child)
    }
    out.properties = properties
  }
  if (node.additionalProperties === false) out.additionalProperties = false
  else if (isCompiledNode(node.additionalProperties)) {
    out.additionalProperties = nodeDescriptor(node.additionalProperties)
  }
  return out
}
