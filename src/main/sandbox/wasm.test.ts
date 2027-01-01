/**
 * SelfImpulse — tests for the sandbox WebAssembly binary gate
 * (@main/sandbox/wasm-parser + @main/sandbox/wasm-validator).
 *
 * Every module under test is a *real* WebAssembly binary assembled in-test by
 * a small buffer builder: LEB128 integers are encoded by hand (single-byte,
 * multi-byte 300 → 0xAC 0x02, over-long), sections are emitted with their
 * size prefixes computed from the actual payload bytes, and every rejection
 * is asserted against the precise parser/validator finding.
 *
 * Coverage map:
 *
 * - LEB128 encoding laws (single byte, multi byte, canonical round trips).
 * - Well-formed modules: empty module, one-function module (byte ranges),
 *   memories with limits, imports of every descriptor kind, custom sections,
 *   data + datacount agreement, element segments, globals, start section.
 * - Malformed rejection: bad magic, wrong version, truncated section size,
 *   duplicate section id, section order violation (datacount after code),
 *   function/code count mismatch, invalid UTF-8 export names, element
 *   without table, data count mismatch, oversized locals vectors, LEB128
 *   overruns, malformed valtype/limits/kind/flags bytes, non-constant
 *   initializer expressions, missing END opcodes.
 * - Validator cross-section rules: export uniqueness and index bounds, type
 *   index bounds, memory/table limit sanity, single memory/table, start
 *   function type, global initializer constness.
 * - `validateWasmFile` I/O paths (real tmp dirs) and `formatIssue`.
 */

import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  formatIssue,
  parseWasmModule,
  WASM_MAGIC_BYTES,
  type ParsedWasmModule,
  type WasmValType
} from './wasm-parser'
import {
  LARGE_FRAME_WARN_THRESHOLD,
  MAX_MEMORY_PAGES,
  validateWasmFile,
  validateWasmModule,
  type ValidationOutcome
} from './wasm-validator'
import { SelfImpulseError } from '@shared/sovereign'

// ---------------------------------------------------------------------------
// The binary builder
// ---------------------------------------------------------------------------

/** Unsigned LEB128, exactly as the spec's binary format defines it. */
export function u32leb(n: number): number[] {
  let v = Math.floor(n) >>> 0
  const out: number[] = []
  for (;;) {
    let b = v & 0x7f
    v >>>= 7
    if (v !== 0) b |= 0x80
    out.push(b)
    if (v === 0) return out
  }
}

/** The 8-byte preamble every module starts with. */
export const PREAMBLE: readonly number[] = [...WASM_MAGIC_BYTES, 1, 0, 0, 0]

/** Emits one section: id byte, size LEB128 (from the payload length), payload. */
function section(id: number, payload: readonly number[]): number[] {
  return [id, ...u32leb(payload.length), ...payload]
}

/** Assembles a module from the preamble plus raw section byte arrays. */
function moduleOf(...parts: readonly (readonly number[])[]): Uint8Array {
  const bytes: number[] = [...PREAMBLE]
  for (const part of parts) bytes.push(...part)
  return new Uint8Array(bytes)
}

/** A length-prefixed UTF-8 name (the parser's `name` production). */
function nameBytes(s: string): number[] {
  const encoded = Array.from(new TextEncoder().encode(s))
  return [...u32leb(encoded.length), ...encoded]
}

/** A length-prefixed name from raw bytes — allows invalid UTF-8 injection. */
function rawName(bytes: readonly number[]): number[] {
  return [...u32leb(bytes.length), ...bytes]
}

// -- section payload builders -----------------------------------------------

interface FuncType {
  params: WasmValType[]
  results: WasmValType[]
}

const VALTYPE: Readonly<Record<WasmValType, number>> = {
  i32: 0x7f,
  i64: 0x7e,
  f32: 0x7d,
  f64: 0x7c,
  v128: 0x7b,
  funcref: 0x70,
  externref: 0x6f
}

function vec(items: readonly number[]): number[] {
  return [...u32leb(items.length), ...items]
}

function typeSection(types: readonly FuncType[]): number[] {
  const entries: number[] = []
  for (const t of types) {
    entries.push(0x60, ...vec(t.params.map((p) => VALTYPE[p])), ...vec(t.results.map((r) => VALTYPE[r])))
  }
  return section(1, [...u32leb(types.length), ...entries])
}

function funcSection(typeIndices: readonly number[]): number[] {
  const payload: number[] = [...u32leb(typeIndices.length)]
  for (const i of typeIndices) payload.push(...u32leb(i))
  return section(3, payload)
}

interface ExportSpec {
  /** Pre-encoded name bytes (raw, so tests can inject invalid UTF-8). */
  name: number[]
  /** 0 = func, 1 = table, 2 = memory, 3 = global. */
  kind: number
  index: number
}

function exportSection(entries: readonly ExportSpec[]): number[] {
  const payload: number[] = [...u32leb(entries.length)]
  for (const e of entries) payload.push(...e.name, e.kind, ...u32leb(e.index))
  return section(7, payload)
}

interface BodySpec {
  /** Local groups as (count, valtype) pairs. */
  locals: Array<[number, WasmValType]>
  /** Trailing instruction bytes (defaults to just the END opcode). */
  code?: number[]
}

function codeSection(bodies: readonly BodySpec[]): number[] {
  const payload: number[] = [...u32leb(bodies.length)]
  for (const body of bodies) {
    const bodyBytes: number[] = [...u32leb(body.locals.length)]
    for (const [count, type] of body.locals) bodyBytes.push(...u32leb(count), VALTYPE[type])
    bodyBytes.push(...(body.code ?? [0x0b]))
    payload.push(...u32leb(bodyBytes.length), ...bodyBytes)
  }
  return section(10, payload)
}

interface MemorySpec {
  min: number
  max?: number
}

function limitsBytes(spec: MemorySpec): number[] {
  return spec.max === undefined ? [0x00, ...u32leb(spec.min)] : [0x01, ...u32leb(spec.min), ...u32leb(spec.max)]
}

function memorySection(mems: readonly MemorySpec[]): number[] {
  const payload: number[] = [...u32leb(mems.length)]
  for (const m of mems) payload.push(...limitsBytes(m))
  return section(5, payload)
}

interface ImportSpec {
  module: string
  field: string
  kind: 'func' | 'table' | 'memory' | 'global'
  /** func: type index. */
  funcTypeIndex?: number
  /** memory: limits. */
  memory?: MemorySpec
  /** table: reftype + limits. */
  table?: { reftype: 'funcref' | 'externref' } & MemorySpec
  /** global: valtype + mutability. */
  global?: { valtype: WasmValType; mutable: boolean }
}

function importSection(imports: readonly ImportSpec[]): number[] {
  const payload: number[] = [...u32leb(imports.length)]
  for (const imp of imports) {
    payload.push(...nameBytes(imp.module), ...nameBytes(imp.field))
    switch (imp.kind) {
      case 'func':
        payload.push(0x00, ...u32leb(imp.funcTypeIndex ?? 0))
        break
      case 'table': {
        const t = imp.table ?? { reftype: 'funcref' as const, min: 1 }
        payload.push(0x01, VALTYPE[t.reftype], ...limitsBytes(t))
        break
      }
      case 'memory':
        payload.push(0x02, ...limitsBytes(imp.memory ?? { min: 1 }))
        break
      case 'global': {
        const g = imp.global ?? { valtype: 'i32' as WasmValType, mutable: false }
        payload.push(0x03, VALTYPE[g.valtype], g.mutable ? 0x01 : 0x00)
        break
      }
    }
  }
  return section(2, payload)
}

function tableSection(entries: ReadonlyArray<{ reftype: 'funcref' | 'externref' } & MemorySpec>): number[] {
  const payload: number[] = [...u32leb(entries.length)]
  for (const t of entries) payload.push(VALTYPE[t.reftype], ...limitsBytes(t))
  return section(4, payload)
}

function globalSection(
  entries: ReadonlyArray<{ valtype: WasmValType; mutable: boolean; init: number[] }>
): number[] {
  const payload: number[] = [...u32leb(entries.length)]
  for (const g of entries) payload.push(VALTYPE[g.valtype], g.mutable ? 0x01 : 0x00, ...g.init)
  return section(6, payload)
}

function startSection(funcIndex: number): number[] {
  return section(8, u32leb(funcIndex))
}

function dataCountSection(count: number): number[] {
  return section(12, u32leb(count))
}

/** An i32.const offset expression, terminated by END. */
function offsetExpr(value: number): number[] {
  return [0x41, ...signedLeb32(value), 0x0b]
}

/** Signed LEB128 for i32 constants (sign bit extended per the spec). */
function signedLeb32(value: number): number[] {
  let v = value | 0
  const out: number[] = []
  for (;;) {
    const b = v & 0x7f
    v >>= 7
    const signBitSet = (b & 0x40) !== 0
    if ((v === 0 && !signBitSet) || (v === -1 && signBitSet)) {
      out.push(b)
      return out
    }
    out.push(b | 0x80)
  }
}

interface DataSpec {
  /** 0 = active (memory 0, offset), 1 = passive. */
  flags: 0 | 1
  offset?: number
  bytes: number[]
}

function dataSection(segments: readonly DataSpec[]): number[] {
  const payload: number[] = [...u32leb(segments.length)]
  for (const seg of segments) {
    if (seg.flags === 0) payload.push(0, ...offsetExpr(seg.offset ?? 0))
    else payload.push(1)
    payload.push(...vec(seg.bytes))
  }
  return section(11, payload)
}

interface ElementSpec {
  /** Shape 0: active, table 0, offset, funcidx vector. */
  flags: 0
  offset: number
  funcIndices: number[]
}

function elementSection(segments: readonly ElementSpec[]): number[] {
  const payload: number[] = [...u32leb(segments.length)]
  for (const seg of segments) {
    payload.push(seg.flags, ...offsetExpr(seg.offset), ...vec(seg.funcIndices.flatMap((i) => u32leb(i))))
  }
  return section(9, payload)
}

function customSection(name: string, data: readonly number[]): number[] {
  return section(0, [...nameBytes(name), ...data])
}

/** One-function module used by several tests: [] -> [] exported as "run". */
function oneFunctionModule(): Uint8Array {
  return moduleOf(
    typeSection([{ params: [], results: [] }]),
    funcSection([0]),
    exportSection([{ name: nameBytes('run'), kind: 0, index: 0 }]),
    codeSection([{ locals: [] }])
  )
}

/** Parses a module and asserts (for the caller's peace of mind) it ran. */
function parse(bytes: Uint8Array): ParsedWasmModule {
  return parseWasmModule(bytes)
}

/** Asserts one finding matching `pattern` exists among the module errors. */
function expectFinding(outcome: { errors: string[] }, pattern: RegExp): void {
  const match = outcome.errors.find((e) => pattern.test(e))
  if (match === undefined) {
    throw new Error(`expected a finding matching ${String(pattern)}; got ${JSON.stringify(outcome.errors)}`)
  }
  expect(match).toBeDefined()
}

// ---------------------------------------------------------------------------
// LEB128
// ---------------------------------------------------------------------------

describe('LEB128 encoding', () => {
  it('encodes single-byte values without a continuation bit', () => {
    expect(u32leb(0)).toEqual([0x00])
    expect(u32leb(1)).toEqual([0x01])
    expect(u32leb(5)).toEqual([0x05])
    expect(u32leb(127)).toEqual([0x7f])
  })

  it('encodes 300 as the two-byte 0xAC 0x02 sequence', () => {
    expect(u32leb(300)).toEqual([0xac, 0x02])
  })

  it('encodes the spec\'s canonical 624485 example', () => {
    expect(u32leb(624_485)).toEqual([0xe5, 0x8e, 0x26])
  })

  it('round-trips through the parser via a memory minimum', () => {
    const bytes = moduleOf(memorySection([{ min: 624_485 }]))
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.memories[0]?.min).toBe(624_485)
  })

  it('encodes signed i32 constants with sign extension', () => {
    expect(signedLeb32(0)).toEqual([0x00])
    expect(signedLeb32(1)).toEqual([0x01])
    expect(signedLeb32(-1)).toEqual([0x7f])
    expect(signedLeb32(63)).toEqual([0x3f])
    expect(signedLeb32(64)).toEqual([0xc0, 0x00])
    expect(signedLeb32(-64)).toEqual([0x40])
    expect(signedLeb32(-123_456)).toEqual([0xc0, 0xbb, 0x78])
  })
})

// ---------------------------------------------------------------------------
// Well-formed modules
// ---------------------------------------------------------------------------

describe('parseWasmModule — well-formed modules', () => {
  it('parses the empty module with zero sections', () => {
    const parsed = parse(new Uint8Array([...PREAMBLE]))
    expect(parsed.byteLength).toBe(8)
    expect(parsed.sections).toEqual([])
    expect(parsed.customs).toEqual([])
    expect(parsed.types).toEqual([])
    expect(parsed.errors).toEqual([])
    expect(parsed.warnings).toEqual([])
    expect(parsed.fatal).toBe(false)
  })

  it('validates the empty module (warnings only, never errors)', () => {
    const outcome = validateWasmModule(new Uint8Array([...PREAMBLE]))
    expect(outcome.valid).toBe(true)
    expect(outcome.errors).toEqual([])
    expect(outcome.sections).toEqual([])
    expect(outcome.warnings).toContain('module exports nothing — it cannot be instantiated usefully')
    expect(outcome.digest).toBe(createHash('sha256').update(new Uint8Array([...PREAMBLE])).digest('hex'))
  })

  it('parses a one-function module and stamps exact byte ranges', () => {
    const bytes = oneFunctionModule()
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.fatal).toBe(false)
    expect(parsed.byteLength).toBe(33)
    // section: id, name, start (id byte), payloadStart, end (exclusive)
    expect(parsed.sections.map((s) => [s.id, s.name, s.start, s.payloadStart, s.end])).toEqual([
      [1, 'type', 8, 10, 14],
      [3, 'function', 14, 16, 18],
      [7, 'export', 18, 20, 27],
      [10, 'code', 27, 29, 33]
    ])
    // Structural invariants over every recorded section.
    for (const s of parsed.sections) {
      expect(s.start).toBeLessThan(s.payloadStart)
      expect(s.payloadStart).toBeLessThanOrEqual(s.end)
      expect(s.end - s.payloadStart).toBeLessThanOrEqual(s.end - s.start)
      expect(s.end).toBeLessThanOrEqual(bytes.byteLength)
    }
  })

  it('carries the one-function module through full validation', () => {
    const outcome = validateWasmModule(oneFunctionModule())
    expect(outcome.valid).toBe(true)
    expect(outcome.errors).toEqual([])
    expect(outcome.warnings).toEqual([])
    expect(outcome.sections.map((s) => s.id)).toEqual([1, 3, 7, 10])
    expect(outcome.imports).toEqual([])
  })

  it('exposes the function type, its export and its code body', () => {
    const parsed = parse(oneFunctionModule())
    expect(parsed.types).toHaveLength(1)
    expect(parsed.types[0]?.params).toEqual([])
    expect(parsed.types[0]?.results).toEqual([])
    expect(parsed.types[0]?.start).toBe(11)
    expect(parsed.types[0]?.end).toBe(14)
    expect(parsed.functionTypeIndices).toEqual([0])
    expect(parsed.exports).toEqual([{ name: 'run', kind: 'func', index: 0 }])
    const body = parsed.codeBodies[0]
    expect(body).toBeDefined()
    expect(body?.index).toBe(0)
    expect(body?.localGroups).toEqual([])
    expect(body?.totalLocals).toBe(0)
    expect(body?.declaredSize).toBe(2)
    expect(body?.endsWithEnd).toBe(true)
    expect(body?.bodyStart).toBe(31)
    expect(body?.end).toBe(33)
  })

  it('aligns function type arity with declared body locals', () => {
    const bytes = moduleOf(
      typeSection([{ params: ['i32'], results: ['i32'] }]),
      funcSection([0]),
      codeSection([{ locals: [[1, 'i32'], [2, 'i64']] }])
    )
    const parsed = parse(bytes)
    expect(parsed.types[0]?.params).toEqual(['i32'])
    expect(parsed.types[0]?.results).toEqual(['i32'])
    expect(parsed.codeBodies[0]?.localGroups).toEqual([
      { count: 1, valType: 'i32' },
      { count: 2, valType: 'i64' }
    ])
    expect(parsed.codeBodies[0]?.totalLocals).toBe(3)
    // frame = 1 param + 3 locals = 4 — far under the 50k limit.
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(true)
  })

  it('parses memory sections with min-only and min+max limits', () => {
    const bytes = moduleOf(memorySection([{ min: 1 }, { min: 2, max: 3 }]))
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.memories).toEqual([
      { flag: 0x00, min: 1, max: null },
      { flag: 0x01, min: 2, max: 3 }
    ])
    // min 2 > max 3 is fine; min 3 > max 2 is not — validator below.
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /the module defines or imports 2 memories; at most one is allowed/)
  })

  it('encodes a 300-page memory minimum as the real multi-byte LEB128', () => {
    const bytes = moduleOf(memorySection([{ min: 300 }]))
    // memory section: id 5 at offset 8, one-byte size, payload = vec + flag + min LEB.
    expect(bytes[8]).toBe(5)
    expect(bytes[9]).toBe(4)
    expect(Array.from(bytes.slice(10, 14))).toEqual([0x01, 0x00, 0xac, 0x02])
    const parsed = parse(bytes)
    expect(parsed.memories[0]?.min).toBe(300)
    expect(parsed.errors).toEqual([])
  })

  it('enumerates func, memory, global and table imports with their descriptors', () => {
    const bytes = moduleOf(
      typeSection([{ params: ['i32'], results: [] }]),
      importSection([
        { module: 'env', field: 'log', kind: 'func', funcTypeIndex: 0 },
        { module: 'env', field: 'mem', kind: 'memory', memory: { min: 1, max: 2 } },
        { module: 'env', field: 'g', kind: 'global', global: { valtype: 'i32', mutable: false } },
        { module: 'env', field: 't', kind: 'table', table: { reftype: 'funcref', min: 1 } }
      ])
    )
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.imports.map((i) => [i.module, i.field, i.kind])).toEqual([
      ['env', 'log', 'func'],
      ['env', 'mem', 'memory'],
      ['env', 'g', 'global'],
      ['env', 't', 'table']
    ])
    expect(parsed.imports[0]?.funcTypeIndex).toBe(0)
    expect(parsed.imports[0]?.memoryLimits).toBeNull()
    expect(parsed.imports[1]?.memoryLimits).toEqual({ flag: 0x01, min: 1, max: 2 })
    expect(parsed.imports[2]?.globalType).toEqual({ valType: 'i32', mutable: false })
    expect(parsed.imports[3]?.table).toEqual({ refType: 'funcref', limits: { flag: 0x00, min: 1, max: null } })

    const outcome: ValidationOutcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(true)
    expect(outcome.imports.map((i) => [i.module, i.field, i.kind])).toEqual([
      ['env', 'log', 'func'],
      ['env', 'mem', 'memory'],
      ['env', 'g', 'global'],
      ['env', 't', 'table']
    ])
  })

  it('accepts a table with limits and reports its reftype', () => {
    const parsed = parse(moduleOf(tableSection([{ reftype: 'funcref', min: 0, max: 10 }])))
    expect(parsed.errors).toEqual([])
    expect(parsed.tables).toEqual([{ refType: 'funcref', limits: { flag: 0x01, min: 0, max: 10 } }])
  })

  it('records custom sections with names and data ranges, interleaved anywhere', () => {
    const bytes = moduleOf(
      customSection('before', [0xaa, 0xbb]),
      typeSection([{ params: [], results: [] }]),
      customSection('after', [0x01])
    )
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.customs.map((c) => c.name)).toEqual(['before', 'after'])
    expect(parsed.customs[0]?.dataStart).toBeLessThan(parsed.customs[0]?.dataEnd ?? -1)
    const first = parsed.customs[0]
    if (first === undefined) throw new Error('custom section missing')
    expect(Array.from(bytes.slice(first.dataStart, first.dataEnd))).toEqual([0xaa, 0xbb])
    // custom sections are recorded as sections too, in stream order.
    expect(parsed.sections.map((s) => s.id)).toEqual([0, 1, 0])
    expect(validateWasmModule(bytes).valid).toBe(true)
  })

  it('warns on unnamed custom sections and duplicate custom names', () => {
    const bytes = moduleOf(customSection('', []), customSection('dup', []), customSection('dup', []))
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(true)
    expect(outcome.warnings.some((w) => /unnamed custom section/.test(w))).toBe(true)
    expect(outcome.warnings.some((w) => /2 custom sections share the name "dup"/.test(w))).toBe(true)
  })

  it('parses data segments with i32.const offsets, including negative and multi-byte', () => {
    const bytes = moduleOf(
      memorySection([{ min: 1 }]),
      dataCountSection(2),
      dataSection([
        { flags: 0, offset: -1, bytes: [0x68, 0x69] },
        { flags: 1, bytes: [0x21] }
      ])
    )
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.dataCount).toBe(2)
    expect(parsed.dataSegments).toHaveLength(2)
    expect(parsed.dataSegments[0]?.flags).toBe(0)
    expect(parsed.dataSegments[0]?.memoryIndex).toBe(0)
    expect(parsed.dataSegments[0]?.offset?.instrs).toEqual([{ opcode: 0x41, operand: -1, raw: null }])
    expect(parsed.dataSegments[0]?.byteLength).toBe(2)
    expect(parsed.dataSegments[1]?.flags).toBe(1)
    expect(parsed.dataSegments[1]?.offset).toBeNull()
    expect(parsed.dataSegments[1]?.memoryIndex).toBeNull()
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(true)
  })

  it('parses active element segments bound to a real table', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      tableSection([{ reftype: 'funcref', min: 1 }]),
      elementSection([{ flags: 0, offset: 0, funcIndices: [0] }]),
      codeSection([{ locals: [] }])
    )
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.elements).toHaveLength(1)
    expect(parsed.elements[0]?.flags).toBe(0)
    expect(parsed.elements[0]?.tableIndex).toBe(0)
    expect(parsed.elements[0]?.funcIndices).toEqual([0])
    expect(parsed.elements[0]?.offset?.instrs[0]).toEqual({ opcode: 0x41, operand: 0, raw: null })
    expect(validateWasmModule(bytes).valid).toBe(true)
  })

  it('parses globals with constant initializers', () => {
    const bytes = moduleOf(
      importSection([{ module: 'env', field: 'seed', kind: 'global', global: { valtype: 'i32', mutable: false } }]),
      globalSection([
        { valtype: 'i32', mutable: false, init: [0x41, ...signedLeb32(42), 0x0b] },
        { valtype: 'i32', mutable: true, init: [0x23, ...u32leb(0), 0x0b] }
      ])
    )
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.globals).toHaveLength(2)
    expect(parsed.globals[0]?.valType).toBe('i32')
    expect(parsed.globals[0]?.mutable).toBe(false)
    expect(parsed.globals[0]?.init.instrs[0]?.operand).toBe(42)
    expect(parsed.globals[1]?.init.instrs[0]?.opcode).toBe(0x23)
    // global.get of an imported immutable global is a legal constant.
    expect(validateWasmModule(bytes).valid).toBe(true)
  })

  it('accepts a start function of type [] -> []', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      startSection(0),
      codeSection([{ locals: [] }])
    )
    expect(validateWasmModule(bytes).valid).toBe(true)
    expect(parse(bytes).start).toBe(0)
  })

  it('rejects a start function with parameters', () => {
    const bytes = moduleOf(
      typeSection([{ params: ['i32'], results: [] }]),
      funcSection([0]),
      startSection(0),
      codeSection([{ locals: [] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /start function must have type \[\] -> \[\]/)
  })

  it('reads float constant payloads as raw byte views', () => {
    const bytes = moduleOf(globalSection([{ valtype: 'f32', mutable: false, init: [0x43, 0, 0, 0x80, 0x3f, 0x0b] }]))
    const parsed = parse(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.globals[0]?.init.instrs[0]?.opcode).toBe(0x43)
    expect(Array.from(parsed.globals[0]?.init.instrs[0]?.raw ?? [])).toEqual([0, 0, 0x80, 0x3f])
  })
})

// ---------------------------------------------------------------------------
// Malformed rejection
// ---------------------------------------------------------------------------

describe('parseWasmModule — structural rejection', () => {
  it('rejects a bad magic with the precise byte offset', () => {
    const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6e, 1, 0, 0, 0]) // last magic byte wrong
    const parsed = parse(bytes)
    expect(parsed.fatal).toBe(true)
    expect(parsed.errors).toHaveLength(1)
    expect(parsed.errors[0]?.message).toMatch(/magic mismatch at byte 3: expected 0x6d, got 0x6e/)
    expect(parsed.errors[0]?.offset).toBe(3)
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /magic mismatch at byte 3/)
  })

  it('rejects an unsupported version', () => {
    const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 2, 0, 0, 0])
    const parsed = parse(bytes)
    expect(parsed.fatal).toBe(true)
    expect(parsed.errors[0]?.message).toMatch(/unsupported version bytes 2 0 0 0 at offset 4/)
    expect(validateWasmModule(bytes).valid).toBe(false)
  })

  it('rejects a module shorter than the preamble', () => {
    const parsed = parse(new Uint8Array([0x00, 0x61, 0x73]))
    expect(parsed.fatal).toBe(true)
    expect(parsed.errors[0]?.message).toMatch(/module too short: 3 bytes/)
  })

  it('rejects a section whose declared size exceeds the remaining bytes', () => {
    // type section declaring 10 payload bytes with only 2 present
    const bytes = new Uint8Array([...PREAMBLE, 1, 10, 1, 0x60])
    const parsed = parse(bytes)
    expect(parsed.fatal).toBe(true)
    expect(parsed.errors[0]?.message).toMatch(
      /section id 1 \(type\) declares 10 payload bytes but only 2 remain in the module/
    )
    expect(parsed.errors[0]?.offset).toBe(8)
  })

  it('rejects a duplicate section id', () => {
    const bytes = moduleOf(memorySection([{ min: 1 }]), memorySection([{ min: 2 }]))
    const parsed = parse(bytes)
    expect(parsed.fatal).toBe(false)
    expectFinding({ errors: parsed.errors.map(formatIssue) }, /duplicate section id 5 \(memory\)/)
    // the duplicate payload is still parsed (for issue collection), so the
    // validator also sees two memories.
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /duplicate section id 5 \(memory\)/)
    expectFinding(outcome, /the module defines or imports 2 memories; at most one is allowed/)
  })

  it('rejects a datacount section placed after the code section', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      codeSection([{ locals: [] }]),
      dataCountSection(1)
    )
    const parsed = parse(bytes)
    expectFinding({ errors: parsed.errors.map(formatIssue) }, /out of order: it must precede the code section/)
    // the out-of-order section is not recorded as a section of the module.
    expect(parsed.sections.map((s) => s.id)).toEqual([1, 3, 10])
    // but its payload was still parsed for issue collection.
    expect(parsed.dataCount).toBe(1)
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /section id 12 \(datacount\) out of order/)
  })

  it('rejects oversized locals vectors in both parser and validator', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      codeSection([{ locals: [[60_000, 'i32']] }])
    )
    const parsed = parse(bytes)
    expectFinding(
      { errors: parsed.errors.map(formatIssue) },
      /code body 0 declares more than 50000 locals \(limit exceeded in local group 0\)/
    )
    expect(parsed.codeBodies[0]?.totalLocals).toBe(60_000)
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /frame of 0 param\(s\) \+ 60000 local\(s\) exceeds the 50000 local limit/)
  })

  it('rejects a code body that does not end with the END opcode', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      codeSection([{ locals: [], code: [0x01] }])
    )
    const parsed = parse(bytes)
    expectFinding({ errors: parsed.errors.map(formatIssue) }, /does not end with the END opcode 0x0b/)
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /truncated body — the instruction stream does not terminate with the END opcode/)
  })

  it('rejects a code body declaring more bytes than the section carries', () => {
    // hand-rolled: body size prefix says 8, only 2 body bytes present
    const payload = [1, 8, 0x00, 0x0b]
    const bytes = moduleOf([10, ...u32leb(payload.length), ...payload])
    const parsed = parse(bytes)
    expect(parsed.fatal).toBe(false)
    expectFinding(
      { errors: parsed.errors.map(formatIssue) },
      /code body 0 declares 8 bytes but only 2 remain in the section \(truncated body\)/
    )
  })

  it('rejects over-long and over-wide LEB128 integers', () => {
    // 6 continuation bytes: the 5th byte still continues past the 32-bit window.
    const long = moduleOf([5, 8, 1, 0, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00])
    const parsedLong = parse(long)
    expect(parsedLong.errors.some((e) => /integer too large/.test(e.message))).toBe(true)

    // 5th byte sets payload bits beyond bit 31 without continuing.
    const wide = moduleOf([5, 7, 1, 0, 0x80, 0x80, 0x80, 0x80, 0x70])
    const parsedWide = parse(wide)
    expect(parsedWide.errors.some((e) => /integer too large: u32 LEB128/.test(e.message))).toBe(true)
  })

  it('rejects vector counts larger than the remaining bytes', () => {
    // type section claiming 200 entries with a 2-byte payload (real LEB128 for 200)
    const bytes = moduleOf([1, 3, 0xc8, 0x01, 0x60])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /vector count 200 exceeds the \d+ remaining bytes/.test(e.message))).toBe(true)
  })

  it('rejects malformed value types', () => {
    // 0x7a is not a valtype in the grammar
    const payload = [1, 0x60, 1, 0x7a, 0]
    const bytes = moduleOf([1, ...u32leb(payload.length), ...payload])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /malformed value type 0x7a/.test(e.message))).toBe(true)
  })

  it('rejects a type entry without the 0x60 functype tag', () => {
    const payload = [1, 0x61, 0, 0]
    const bytes = moduleOf([1, ...u32leb(payload.length), ...payload])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /expected functype tag 0x60, got 0x61/.test(e.message))).toBe(true)
  })

  it('rejects malformed limits flags', () => {
    // flag 0x02 (the memory64/threads shapes are out of scope)
    const bytes = moduleOf([5, 3, 1, 2, 1])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /malformed limits flag 2/.test(e.message))).toBe(true)
  })

  it('rejects malformed import and export descriptor kinds', () => {
    const impBytes = moduleOf([2, 7, 1, 1, 109, 1, 102, 9, 0])
    expect(parse(impBytes).errors.some((e) => /malformed descriptor kind 0x09/.test(e.message))).toBe(true)

    const expPayload = [1, ...nameBytes('x'), 4, 0]
    const expBytes = moduleOf([7, ...u32leb(expPayload.length), ...expPayload])
    expect(parse(expBytes).errors.some((e) => /malformed kind 0x04/.test(e.message))).toBe(true)
  })

  it('rejects unsupported data segment flags', () => {
    const payload = [1, 3, 0]
    const bytes = moduleOf([11, ...u32leb(payload.length), ...payload])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /data segment 0: unsupported flags value 3 \(0-2\)/.test(e.message))).toBe(true)
  })

  it('rejects unsupported element segment flags', () => {
    const payload = [1, 8, 0x41, 0, 0x0b, 0]
    const bytes = moduleOf([9, ...u32leb(payload.length), ...payload])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /element segment 0: unsupported flags value 8 \(0-7\)/.test(e.message))).toBe(true)
  })

  it('rejects non-constant opcodes inside initializer expressions', () => {
    // global init starting with 0x10 (call) — not in the const subset
    const bytes = moduleOf([6, 4, 1, 0x7f, 0x00, 0x10])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /non-constant opcode 0x10/.test(e.message))).toBe(true)
  })

  it('rejects malformed mutability bytes', () => {
    const impPayload = [1, ...nameBytes('m'), ...nameBytes('f'), 3, 0x7f, 2]
    const bytes = moduleOf([2, ...u32leb(impPayload.length), ...impPayload])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /malformed mutability 0x02/.test(e.message))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Validator cross-section rules
// ---------------------------------------------------------------------------

describe('validateWasmModule — cross-section conformance', () => {
  it('rejects a function/code section count mismatch', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }, { params: [], results: [] }]),
      funcSection([0]),
      codeSection([{ locals: [] }, { locals: [] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(
      outcome,
      /function\/code section mismatch: the function section declares 1 function\(s\) but the code section carries 2/
    )
  })

  it('rejects a function section without a code section', () => {
    const bytes = moduleOf(typeSection([{ params: [], results: [] }]), funcSection([0]))
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /function\/code section mismatch: the function section declares 1 function\(s\) but the code section carries 0/)
  })

  it('rejects an export name that is not valid UTF-8', () => {
    // 0xc3 0x28 is an invalid two-byte sequence (second byte not a continuation)
    const expPayload = [1, ...rawName([0xc3, 0x28]), 0, 0]
    const bytes = moduleOf([7, ...u32leb(expPayload.length), ...expPayload])
    const parsed = parse(bytes)
    expect(parsed.errors.some((e) => /malformed UTF-8 encoding in name/.test(e.message))).toBe(true)
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /malformed UTF-8 encoding in name/)
  })

  it('rejects an active element segment when the module has no table', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      elementSection([{ flags: 0, offset: 0, funcIndices: [0] }]),
      codeSection([{ locals: [] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /element segment 0: active segment but the module has no table/)
  })

  it('rejects an element segment referencing a missing function', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      tableSection([{ reftype: 'funcref', min: 1 }]),
      elementSection([{ flags: 0, offset: 0, funcIndices: [3] }]),
      codeSection([{ locals: [] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /element segment 0: func index 3 is out of range \(the module has 1 function\(s\)\)/)
  })

  it('rejects a data count that disagrees with the data section', () => {
    const bytes = moduleOf(memorySection([{ min: 1 }]), dataCountSection(1))
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /data count section declares 1 segment\(s\) but the data section carries 0/)
  })

  it('rejects duplicate export names', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      exportSection([
        { name: nameBytes('run'), kind: 0, index: 0 },
        { name: nameBytes('run'), kind: 0, index: 0 }
      ]),
      codeSection([{ locals: [] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /duplicate export name "run"/)
  })

  it('rejects export indices pointing past the real entities', () => {
    const funcBytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      exportSection([{ name: nameBytes('go'), kind: 0, index: 5 }]),
      codeSection([{ locals: [] }])
    )
    expectFinding(
      validateWasmModule(funcBytes),
      /export "go": func index 5 is out of range \(the module has 1 function\(s\)\)/
    )

    const memBytes = moduleOf(
      memorySection([{ min: 1 }]),
      exportSection([{ name: nameBytes('m'), kind: 2, index: 0 }])
    )
    expect(validateWasmModule(memBytes).valid).toBe(true)
    const noMemBytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      exportSection([{ name: nameBytes('m'), kind: 2, index: 0 }])
    )
    expectFinding(
      validateWasmModule(noMemBytes),
      /export "m": memory index 0 is out of range \(the module has 0 memorie\(s\)\)/
    )
  })

  it('rejects function type indices outside the type section', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([7]),
      codeSection([{ locals: [] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /function #0: type index 7 is out of range \(the type section has 1 entries\)/)
  })

  it('rejects imported func type indices outside the type section', () => {
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      importSection([{ module: 'env', field: 'f', kind: 'func', funcTypeIndex: 4 }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(
      outcome,
      /imported func #0 \(env\.f\): type index 4 is out of range \(the type section has 1 entries\)/
    )
  })

  it('rejects memory limits where min exceeds max', () => {
    const bytes = moduleOf(memorySection([{ min: 5, max: 3 }]))
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /memory #0: minimum 5 exceeds maximum 3/)
  })

  it('rejects memories beyond the 4 GiB page ceiling', () => {
    expect(MAX_MEMORY_PAGES).toBe(65_536)
    const bytes = moduleOf(memorySection([{ min: MAX_MEMORY_PAGES + 1 }]))
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /minimum 65537 pages exceeds the 65536-page \(4 GiB\) ceiling/)

    const maxBytes = moduleOf(memorySection([{ min: 1, max: MAX_MEMORY_PAGES + 1 }]))
    expectFinding(
      validateWasmModule(maxBytes),
      /maximum 65537 pages exceeds the 65536-page \(4 GiB\) ceiling/
    )
  })

  it('rejects a global initializer reading a mutable imported global', () => {
    const bytes = moduleOf(
      importSection([{ module: 'env', field: 'seed', kind: 'global', global: { valtype: 'i32', mutable: true } }]),
      globalSection([{ valtype: 'i32', mutable: false, init: [0x23, 0, 0x0b] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /references the imported global env\.seed, which is mutable/)
  })

  it('rejects a global initializer reading a non-imported global', () => {
    const bytes = moduleOf(
      globalSection([
        { valtype: 'i32', mutable: false, init: [0x41, 1, 0x0b] },
        { valtype: 'i32', mutable: false, init: [0x23, 0, 0x0b] }
      ])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /initializer global\.get 0 does not reference an imported global/)
  })

  it('rejects a start function index out of range', () => {
    const bytes = moduleOf(typeSection([{ params: [], results: [] }]), startSection(3))
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /start function index 3 is out of range \(the module has 0 function\(s\)\)/)
  })

  it('flags two imported tables as an MVP violation', () => {
    const bytes = moduleOf(
      importSection([
        { module: 'env', field: 't1', kind: 'table', table: { reftype: 'funcref', min: 1 } },
        { module: 'env', field: 't2', kind: 'table', table: { reftype: 'funcref', min: 1 } }
      ])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /the module defines or imports 2 tables; at most one is allowed/)
  })

  it('warns (but does not fail) on unusually large frames', () => {
    expect(LARGE_FRAME_WARN_THRESHOLD).toBe(10_000)
    const bytes = moduleOf(
      typeSection([{ params: [], results: [] }]),
      funcSection([0]),
      codeSection([{ locals: [[10_001, 'i32']] }])
    )
    const outcome = validateWasmModule(bytes)
    expect(outcome.valid).toBe(true)
    expect(outcome.warnings.some((w) => /unusually large frame \(0 params \+ 10001 locals\)/.test(w))).toBe(true)
  })

  it('computes the digest over the exact input bytes', () => {
    const bytes = oneFunctionModule()
    const outcome = validateWasmModule(bytes)
    expect(outcome.digest).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(outcome.digest).toMatch(/^[0-9a-f]{64}$/)
    // a single flipped byte changes the digest
    const flipped = new Uint8Array(bytes)
    flipped[flipped.byteLength - 1] = 0x0c
    expect(validateWasmModule(flipped).digest).not.toBe(outcome.digest)
  })
})

// ---------------------------------------------------------------------------
// File-based validation
// ---------------------------------------------------------------------------

describe('validateWasmFile', () => {
  const dirs: string[] = []

  function tmpFile(name: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'si-wasm-'))
    dirs.push(dir)
    return join(dir, name)
  }

  it('validates a module read from disk', async () => {
    const file = tmpFile('mod.wasm')
    writeFileSync(file, oneFunctionModule())
    const outcome = await validateWasmFile(file)
    expect(outcome.valid).toBe(true)
    expect(outcome.digest).toBe(createHash('sha256').update(oneFunctionModule()).digest('hex'))
  })

  it('reports invalid modules read from disk without throwing', async () => {
    const file = tmpFile('bad.wasm')
    writeFileSync(file, new Uint8Array([0x00, 0x61, 0x73, 0x6d, 2, 0, 0, 0]))
    const outcome = await validateWasmFile(file)
    expect(outcome.valid).toBe(false)
    expectFinding(outcome, /unsupported version bytes 2 0 0 0/)
  })

  it('throws INVALID_INPUT for a missing file', async () => {
    const file = tmpFile('missing.wasm')
    await expect(validateWasmFile(file)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(validateWasmFile(file)).rejects.toThrow(/cannot read module/)
  })

  it('rejects non-Uint8Array input defensively', () => {
    expect(() => validateWasmModule(null as unknown as Uint8Array)).toThrow(SelfImpulseError)
  })

  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })
})

// ---------------------------------------------------------------------------
// formatIssue
// ---------------------------------------------------------------------------

describe('formatIssue', () => {
  it('prefixes plain messages with their offset', () => {
    expect(formatIssue({ offset: 12, message: 'boom' })).toBe('offset 12: boom')
  })

  it('keeps already-offset messages untouched', () => {
    expect(formatIssue({ offset: 3, message: 'offset 9: boom' })).toBe('offset 9: boom')
  })

  it('handles offset zero', () => {
    expect(formatIssue({ offset: 0, message: 'start' })).toBe('offset 0: start')
  })
})
