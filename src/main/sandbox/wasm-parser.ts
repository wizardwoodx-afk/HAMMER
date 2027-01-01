/**
 * SelfImpulse — the sandbox WebAssembly binary parser.
 *
 * A hand-written, allocation-frugal parser for the WebAssembly binary module
 * format (the "MVP + reference-types" core grammar) used as the first gate of
 * capability-secure tool isolation: a `.wasm` module only ever enters the
 * microVM after the parser and the validator have accepted it.
 *
 * What this file implements, per the WebAssembly spec's binary format:
 *
 * - The 8-byte preamble: the `\0asm` magic (0x00 0x61 0x73 0x6d) and the
 *   one-byte little-endian version 1.
 * - LEB128 variable-length integers: unsigned u32 with the spec's "at most
 *   ceil(N/7) bytes and no unused bits set" rule, plus signed s32/s33/s64
 *   decoding (with sign-extension validation) for constant operands.
 * - All twelve standard sections — custom (0), type (1), import (2),
 *   function (3), table (4), memory (5), global (6), export (7), start (8),
 *   element (9), code (10), data (11) and data count (12) — including the
 *   spec's placement rule that the data-count section, although its id is
 *   12, must appear *between* the element section and the code section.
 *   Custom sections may interleave anywhere; standard sections must appear
 *   in strictly increasing canonical order and never twice.
 * - Type section entries (0x60 function types with vectors of value types:
 *   i32/i64/f32/f64/v128/funcref/externref), import entries (func, table,
 *   memory and global descriptors with limits flag 0x00 = min-only and
 *   0x01 = min+max), export entries (kind byte + UTF-8 name), global entries
 *   with constant initializer expressions, all eight element-segment flag
 *   shapes, size-prefixed code bodies (locals vector; instructions are NOT
 *   interpreted — only body-size bounds, exact consumption, the local count
 *   limit and the trailing END opcode are verified), and data segments.
 * - Structured results with exact byte ranges for every section, entry and
 *   expression so downstream tooling can point at the offending bytes.
 *
 * Error model: the parser is recovering, not throwing. Malformed input is
 * recorded as offset-stamped issues on the parsed result; a failure that
 * destroys the section boundary (bad preamble, section size overrunning the
 * buffer) is marked fatal and parsing stops. Callers hand the result to
 * `@main/sandbox/wasm-validator` for the conformance verdict.
 *
 * Node builtins only; no external dependencies.
 */

import { SelfImpulseError } from '../sovereign-support/contracts'

/** The `\0asm` magic every module must start with, as raw bytes. */
export const WASM_MAGIC_BYTES = [0x00, 0x61, 0x73, 0x6d] as const

/** The only module version the core spec defines. */
export const WASM_VERSION = 1

/** Section ids per the binary format grammar. */
export const SectionId = {
  custom: 0,
  type: 1,
  import: 2,
  function: 3,
  table: 4,
  memory: 5,
  global: 6,
  export: 7,
  start: 8,
  element: 9,
  code: 10,
  data: 11,
  dataCount: 12
} as const

/** Human-readable section names, keyed by id, for error messages. */
export const SECTION_NAMES: Readonly<Record<number, string>> = {
  0: 'custom',
  1: 'type',
  2: 'import',
  3: 'function',
  4: 'table',
  5: 'memory',
  6: 'global',
  7: 'export',
  8: 'start',
  9: 'element',
  10: 'code',
  11: 'data',
  12: 'datacount'
}

/**
 * Canonical ordering rank for standard sections. The data-count section
 * (id 12) sits between element (rank 9) and code (rank 10) in the byte
 * stream even though its numeric id is the largest — this table is the
 * spec's module grammar order, not numeric order.
 */
export const SECTION_ORDER_RANK: Readonly<Record<number, number>> = {
  1: 1,
  2: 2,
  3: 3,
  4: 4,
  5: 5,
  6: 6,
  7: 7,
  8: 8,
  9: 9,
  12: 10,
  10: 11,
  11: 12
}

/** The single-byte value types of the core grammar (plus SIMD v128). */
export type WasmValType =
  | 'i32'
  | 'i64'
  | 'f32'
  | 'f64'
  | 'v128'
  | 'funcref'
  | 'externref'

/** Value-type opcode bytes, keyed by name. */
export const VALTYPE_CODES: Readonly<Record<WasmValType, number>> = {
  i32: 0x7f,
  i64: 0x7e,
  f32: 0x7d,
  f64: 0x7c,
  v128: 0x7b,
  funcref: 0x70,
  externref: 0x6f
}

const VALTYPE_NAMES: Readonly<Record<number, WasmValType>> = {
  0x7f: 'i32',
  0x7e: 'i64',
  0x7d: 'f32',
  0x7c: 'f64',
  0x7b: 'v128',
  0x70: 'funcref',
  0x6f: 'externref'
}

/** Reference types (the reftype production: a subset of valtype). */
export type WasmRefType = 'funcref' | 'externref'

/** Import/export/element descriptor kinds. */
export type WasmExternalKind = 'func' | 'table' | 'memory' | 'global'

const EXTERNAL_KIND_NAMES: Readonly<Record<number, WasmExternalKind>> = {
  0: 'func',
  1: 'table',
  2: 'memory',
  3: 'global'
}

/** Byte offsets are half-open intervals: `[start, end)`. */
export interface ByteRange {
  start: number
  end: number
}

/** An offset-stamped parser or validator finding. */
export interface WasmIssue {
  /** Byte offset the issue was detected at (best effort, always >= 0). */
  offset: number
  message: string
}

/** One parsed section header with its byte range. */
export interface WasmSectionInfo {
  id: number
  name: string
  /** Offset of the section id byte. */
  start: number
  /** Exclusive end offset (after the payload). */
  end: number
  /** Offset where the payload begins (after id + size LEB128). */
  payloadStart: number
}

/** A custom (id 0) section: name plus raw data range. */
export interface WasmCustomSection extends WasmSectionInfo {
  name: string
  dataStart: number
  dataEnd: number
}

/** The limits production shared by tables and memories. */
export interface WasmLimits {
  /** 0x00 = minimum only, 0x01 = minimum and maximum. */
  flag: 0x00 | 0x01
  min: number
  max: number | null
}

/** A parsed function type (the 0x60 form). */
export interface WasmFuncType extends ByteRange {
  params: WasmValType[]
  results: WasmValType[]
}

/** A parsed import entry. */
export interface WasmImport extends ByteRange {
  module: string
  field: string
  kind: WasmExternalKind
  /** func imports: the type index; other kinds: null. */
  funcTypeIndex: number | null
  /** table imports: ref type + limits; other kinds: null. */
  table: { refType: WasmRefType; limits: WasmLimits } | null
  /** memory imports: limits; other kinds: null. */
  memoryLimits: WasmLimits | null
  /** global imports: value type + mutability; other kinds: null. */
  globalType: { valType: WasmValType; mutable: boolean } | null
}

/** A parsed table entry. */
export interface WasmTable {
  refType: WasmRefType
  limits: WasmLimits
}

/** A parsed export entry. */
export interface WasmExport {
  name: string
  kind: WasmExternalKind
  index: number
}

/** A parsed global entry. */
export interface WasmGlobal {
  valType: WasmValType
  mutable: boolean
  init: WasmConstExpr
}

/** One constant instruction inside an initializer expression. */
export interface WasmConstInstr {
  opcode: number
  /** Decoded integer immediate or index; null when the op has none. */
  operand: number | null
  /** For float constants, the raw 4/8 payload bytes (a view, no copy). */
  raw: Uint8Array | null
}

/** A constant initializer expression, parsed to its END opcode. */
export interface WasmConstExpr extends ByteRange {
  instrs: WasmConstInstr[]
}

/** A size-prefixed code body: locals vector + an uninterpreted body. */
export interface WasmCodeBody {
  /** Index within the code section (i.e. of the local, non-imported func). */
  index: number
  /** Offset of the size LEB128 prefix. */
  sizeStart: number
  /** Offset where the body (locals vector) begins. */
  bodyStart: number
  /** Exclusive end offset of the body. */
  end: number
  /** The declared body size in bytes (from the size prefix). */
  declaredSize: number
  localGroups: Array<{ count: number; valType: WasmValType }>
  /** Sum of all local-group counts (params are NOT included). */
  totalLocals: number
  /** Whether the body's final byte is the END opcode 0x0b. */
  endsWithEnd: boolean
}

/**
 * An element segment in any of the eight flag shapes. Active shapes carry an
 * offset constant expression; passive/declared shapes do not.
 */
export interface WasmElementSegment extends ByteRange {
  flags: number
  /** Active segments: target table index (0 for shapes 0 and 4). */
  tableIndex: number | null
  /** Active segments: the offset constant expression. */
  offset: WasmConstExpr | null
  /** Shapes 1-3: the elemkind byte (must be 0x00 = funcref). */
  elemKind: number | null
  /** Shapes 5-7: the element reference type. */
  refType: WasmRefType | null
  /** Shapes 0-3: the function index vector. */
  funcIndices: number[]
  /** Shapes 4-7: per-element constant expressions. */
  exprs: WasmConstExpr[]
}

/** A data segment (active with offset, or passive). */
export interface WasmDataSegment extends ByteRange {
  flags: number
  /** Active segments: target memory index (0 for shape 0). */
  memoryIndex: number | null
  /** Active segments: the offset constant expression. */
  offset: WasmConstExpr | null
  /** Range of the raw payload bytes (a view, not a copy). */
  byteRange: ByteRange
  byteLength: number
}

/** The full parse product of one module. */
export interface ParsedWasmModule {
  byteLength: number
  sections: WasmSectionInfo[]
  customs: WasmCustomSection[]
  types: WasmFuncType[]
  imports: WasmImport[]
  /** Type indices of the locally defined (non-imported) functions. */
  functionTypeIndices: number[]
  tables: WasmTable[]
  memories: WasmLimits[]
  globals: WasmGlobal[]
  exports: WasmExport[]
  /** The start function index, when a start section is present. */
  start: number | null
  elements: WasmElementSegment[]
  codeBodies: WasmCodeBody[]
  dataSegments: WasmDataSegment[]
  /** The data-count section value, when present. */
  dataCount: number | null
  errors: WasmIssue[]
  warnings: WasmIssue[]
  /** True when a structural failure stopped the parse early. */
  fatal: boolean
}

/** Constant-instruction opcodes accepted inside initializer expressions. */
const CONST_OPCODE = {
  end: 0x0b,
  i32Const: 0x41,
  i64Const: 0x42,
  f32Const: 0x43,
  f64Const: 0x44,
  globalGet: 0x23,
  refNull: 0xd0,
  refFunc: 0xd2
} as const

/** Largest number of locals (groups summed) accepted in one code body. */
export const MAX_FUNC_LOCALS = 50_000

/** Longest accepted single name (module/field/export/custom), in bytes. */
const MAX_NAME_BYTES = 4096

/**
 * Parse a WebAssembly binary module. Structural failures are recorded on
 * the returned module instead of thrown; `fatal` marks a parse that stopped
 * early. The input bytes are read in place — nothing is mutated, nothing is
 * retained beyond sub-views.
 */
export function parseWasmModule(bytes: Uint8Array): ParsedWasmModule {
  if (!(bytes instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'wasm: module bytes must be a Uint8Array')
  }
  const module: ParsedWasmModule = {
    byteLength: bytes.byteLength,
    sections: [],
    customs: [],
    types: [],
    imports: [],
    functionTypeIndices: [],
    tables: [],
    memories: [],
    globals: [],
    exports: [],
    start: null,
    elements: [],
    codeBodies: [],
    dataSegments: [],
    dataCount: null,
    errors: [],
    warnings: [],
    fatal: false
  }
  const reader = new WasmReader(bytes, 0, bytes.byteLength, module.errors)
  if (!readPreamble(reader, module)) {
    module.fatal = true
    return module
  }
  let lastRank = 0
  let lastSectionName = 'preamble'
  while (reader.remaining() > 0) {
    const sectionStart = reader.offset
    let sectionId: number
    try {
      sectionId = reader.readU8()
    } catch {
      module.errors.push({
        offset: sectionStart,
        message: 'unexpected end of module while reading a section id'
      })
      module.fatal = true
      break
    }
    let payloadStart: number
    let payloadEnd: number
    try {
      const size = reader.readVarU32()
      payloadStart = reader.offset
      payloadEnd = payloadStart + size
      if (payloadEnd > reader.limit) {
        module.errors.push({
          offset: sectionStart,
          message: `section id ${sectionId} (${SECTION_NAMES[sectionId] ?? 'unknown'}) declares ${size} payload bytes but only ${reader.limit - payloadStart} remain in the module`
        })
        module.fatal = true
        break
      }
    } catch (e) {
      module.errors.push({
        offset: sectionStart,
        message: `malformed section size prefix for section id ${sectionId}: ${issueMessage(e)}`
      })
      module.fatal = true
      break
    }
    if (sectionId !== SectionId.custom) {
      if (sectionId < 1 || sectionId > 12) {
        module.errors.push({ offset: sectionStart, message: `malformed section id ${sectionId}` })
        module.fatal = true
        break
      }
      const rank = SECTION_ORDER_RANK[sectionId] as number
      const name = SECTION_NAMES[sectionId] as string
      if (rank <= lastRank) {
        const why =
          rank === lastRank
            ? `duplicate section id ${sectionId} (${name})`
            : `section id ${sectionId} (${name}) out of order: it must precede the ${lastSectionName} section`
        module.errors.push({ offset: sectionStart, message: why })
        // Order violations keep a valid payload boundary; skip the payload
        // and keep scanning so as many issues as possible surface in one
        // pass. The duplicate/out-of-order section is not recorded as a
        // section (its content is still parsed for issue collection).
        const info: WasmSectionInfo = {
          id: sectionId,
          name,
          start: sectionStart,
          end: payloadEnd,
          payloadStart
        }
        try {
          parseSectionPayload(sectionId, reader.sub(payloadEnd), module, info)
        } catch (e) {
          module.errors.push({
            offset: reader.offset,
            message: `offset ${issueOffset(e)}: ${issueMessage(e)}`
          })
        }
        reader.seek(payloadEnd)
        continue
      }
      lastRank = rank
      lastSectionName = name
    }
    const info: WasmSectionInfo = {
      id: sectionId,
      name: SECTION_NAMES[sectionId] ?? 'custom',
      start: sectionStart,
      end: payloadEnd,
      payloadStart
    }
    module.sections.push(info)
    try {
      parseSectionPayload(sectionId, reader.sub(payloadEnd), module, info)
    } catch (e) {
      module.errors.push({
        offset: issueOffset(e),
        message: `offset ${issueOffset(e)}: ${issueMessage(e)}`
      })
    }
    reader.seek(payloadEnd)
  }
  if (module.fatal) {
    module.warnings.push({ offset: reader.offset, message: 'parsing stopped early: module structure is unrecoverable' })
  }
  return module
}

/** Reads and validates the 8-byte preamble. Returns false on mismatch. */
function readPreamble(reader: WasmReader, module: ParsedWasmModule): boolean {
  if (reader.remaining() < 8) {
    module.errors.push({
      offset: 0,
      message: `module too short: ${reader.remaining()} bytes, the preamble alone needs 8`
    })
    return false
  }
  for (let i = 0; i < WASM_MAGIC_BYTES.length; i++) {
    const b = reader.readU8()
    if (b !== WASM_MAGIC_BYTES[i]) {
      module.errors.push({
        offset: i,
        message: `magic mismatch at byte ${i}: expected 0x${WASM_MAGIC_BYTES[i].toString(16).padStart(2, '0')}, got 0x${b.toString(16).padStart(2, '0')} (the \\0asm signature is missing)`
      })
      return false
    }
  }
  const versionBytes: number[] = []
  for (let i = 0; i < 4; i++) versionBytes.push(reader.readU8())
  if (
    versionBytes[0] !== WASM_VERSION ||
    versionBytes[1] !== 0 ||
    versionBytes[2] !== 0 ||
    versionBytes[3] !== 0
  ) {
    module.errors.push({
      offset: 4,
      message: `unsupported version bytes ${versionBytes.join(' ')} at offset 4 (expected 1 0 0 0)`
    })
    return false
  }
  return true
}

/**
 * Parses one section's payload against a reader bounded to the payload.
 * Any thrown issue is caught by the caller and recorded without losing the
 * section boundary.
 */
function parseSectionPayload(
  sectionId: number,
  reader: WasmReader,
  module: ParsedWasmModule,
  info: WasmSectionInfo
): void {
  switch (sectionId) {
    case SectionId.custom:
      parseCustomSection(reader, module, info)
      return
    case SectionId.type:
      parseTypeSection(reader, module)
      return
    case SectionId.import:
      parseImportSection(reader, module)
      return
    case SectionId.function:
      parseFunctionSection(reader, module)
      return
    case SectionId.table:
      parseTableSection(reader, module)
      return
    case SectionId.memory:
      parseMemorySection(reader, module)
      return
    case SectionId.global:
      parseGlobalSection(reader, module)
      return
    case SectionId.export:
      parseExportSection(reader, module)
      return
    case SectionId.start:
      module.start = reader.readVarU32()
      return
    case SectionId.element:
      parseElementSection(reader, module)
      return
    case SectionId.code:
      parseCodeSection(reader, module)
      return
    case SectionId.data:
      parseDataSection(reader, module)
      return
    case SectionId.dataCount:
      module.dataCount = reader.readVarU32()
      return
    default:
      // Unreachable: the section loop screens ids 1..12 and custom is 0.
      module.errors.push({ offset: info.start, message: `unhandled section id ${sectionId}` })
  }
}

/** Custom sections: a name, then free-form data. */
function parseCustomSection(
  reader: WasmReader,
  module: ParsedWasmModule,
  info: WasmSectionInfo
): void {
  const name = reader.readName()
  const custom: WasmCustomSection = {
    ...info,
    name: name.value,
    dataStart: reader.offset,
    dataEnd: reader.limit
  }
  module.customs.push(custom)
  if (name.value.length === 0) {
    module.warnings.push({ offset: name.start, message: 'unnamed custom section (empty name)' })
  }
  reader.seek(reader.limit)
}

/** Type section: vector of 0x60-prefixed function types. */
function parseTypeSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const start = reader.offset
    const form = reader.readU8()
    if (form !== 0x60) {
      throw new WasmParseIssue(
        reader.offset - 1,
        `type ${i}: expected functype tag 0x60, got 0x${form.toString(16).padStart(2, '0')}`
      )
    }
    const params = readValTypeVec(reader, `type ${i} params`)
    const results = readValTypeVec(reader, `type ${i} results`)
    module.types.push({ start, end: reader.offset, params, results })
  }
}

/** Import section: vector of (module, field, descriptor) triples. */
function parseImportSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const start = reader.offset
    const moduleName = reader.readName()
    const fieldName = reader.readName()
    const kindByte = reader.readU8()
    const kind = EXTERNAL_KIND_NAMES[kindByte]
    if (kind === undefined) {
      throw new WasmParseIssue(
        reader.offset - 1,
        `import ${i}: malformed descriptor kind 0x${kindByte.toString(16).padStart(2, '0')}`
      )
    }
    const entry: WasmImport = {
      start,
      end: 0,
      module: moduleName.value,
      field: fieldName.value,
      kind,
      funcTypeIndex: null,
      table: null,
      memoryLimits: null,
      globalType: null
    }
    switch (kind) {
      case 'func':
        entry.funcTypeIndex = reader.readVarU32()
        break
      case 'table':
        entry.table = { refType: readRefType(reader), limits: readLimits(reader) }
        break
      case 'memory':
        entry.memoryLimits = readLimits(reader)
        break
      case 'global':
        entry.globalType = { valType: readValType(reader), mutable: readMutability(reader) }
        break
    }
    entry.end = reader.offset
    module.imports.push(entry)
  }
}

/** Function section: vector of type indices (bodies come from code). */
function parseFunctionSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    module.functionTypeIndices.push(reader.readVarU32())
  }
}

/** Table section: vector of (reftype, limits). */
function parseTableSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const refType = readRefType(reader)
    const limits = readLimits(reader)
    module.tables.push({ refType, limits })
  }
}

/** Memory section: vector of limits. */
function parseMemorySection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    module.memories.push(readLimits(reader))
  }
}

/** Global section: vector of (globaltype, constant init expr). */
function parseGlobalSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const valType = readValType(reader)
    const mutable = readMutability(reader)
    const init = readConstExpr(reader)
    module.globals.push({ valType, mutable, init })
  }
}

/** Export section: vector of (name, kind byte, index). */
function parseExportSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const name = reader.readName()
    const kindByte = reader.readU8()
    const kind = EXTERNAL_KIND_NAMES[kindByte]
    if (kind === undefined) {
      throw new WasmParseIssue(
        reader.offset - 1,
        `export ${i}: malformed kind 0x${kindByte.toString(16).padStart(2, '0')}`
      )
    }
    const index = reader.readVarU32()
    module.exports.push({ name: name.value, kind, index })
  }
}

/**
 * Element section: vector of segments. All eight flag shapes of the
 * reference-types grammar are accepted:
 *
 * - 0: active, table 0, offset expr, vector of funcidx
 * - 1: passive, elemkind, vector of funcidx
 * - 2: active, explicit table index, offset expr, elemkind, vector of funcidx
 * - 3: declared, elemkind, vector of funcidx
 * - 4: active, table 0, offset expr, vector of exprs
 * - 5: passive, reftype, vector of exprs
 * - 6: active, explicit table index, offset expr, reftype, vector of exprs
 * - 7: declared, reftype, vector of exprs
 */
function parseElementSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const start = reader.offset
    const flags = reader.readVarU32()
    if (flags > 7) {
      throw new WasmParseIssue(
        reader.offset,
        `element segment ${i}: unsupported flags value ${flags} (0-7)`
      )
    }
    const seg: WasmElementSegment = {
      start,
      end: 0,
      flags,
      tableIndex: null,
      offset: null,
      elemKind: null,
      refType: null,
      funcIndices: [],
      exprs: []
    }
    const active = (flags & 0x01) === 0
    const explicitTable = (flags & 0x02) !== 0
    const usesExprs = (flags & 0x04) !== 0
    if (active) {
      seg.tableIndex = explicitTable ? reader.readVarU32() : 0
      seg.offset = readConstExpr(reader)
      if (explicitTable) {
        // Shapes 2 and 6 name their element type after the offset expr.
        if (usesExprs) {
          seg.refType = readRefType(reader)
        } else {
          seg.elemKind = readElemKind(reader)
        }
      }
    } else if (usesExprs) {
      // Shapes 5 and 7 name the element reference type up front.
      seg.refType = readRefType(reader)
    } else {
      // Shapes 1 and 3 carry an elemkind byte.
      seg.elemKind = readElemKind(reader)
    }
    if (usesExprs) {
      const n = reader.readVecCount()
      for (let j = 0; j < n; j++) seg.exprs.push(readConstExpr(reader))
    } else {
      const n = reader.readVecCount()
      for (let j = 0; j < n; j++) seg.funcIndices.push(reader.readVarU32())
    }
    seg.end = reader.offset
    module.elements.push(seg)
  }
}

/**
 * Code section: vector of bodies. Each body is a size-prefixed locals vector
 * followed by the instruction stream. Instructions are deliberately NOT
 * interpreted — the sandbox only verifies that the declared size fits the
 * section, that the locals vector is well-formed and within the local-count
 * limit, and that the body terminates with the END opcode.
 */
function parseCodeSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const sizeStart = reader.offset
    const declaredSize = reader.readVarU32()
    const bodyStart = reader.offset
    const bodyEnd = bodyStart + declaredSize
    if (bodyEnd > reader.limit) {
      throw new WasmParseIssue(
        sizeStart,
        `code body ${i} declares ${declaredSize} bytes but only ${reader.limit - bodyStart} remain in the section (truncated body)`
      )
    }
    const body: WasmCodeBody = {
      index: i,
      sizeStart,
      bodyStart,
      end: bodyEnd,
      declaredSize,
      localGroups: [],
      totalLocals: 0,
      endsWithEnd:
        declaredSize > 0 && reader.peekByteAt(bodyEnd - 1) === CONST_OPCODE.end
    }
    const bodyReader = reader.sub(bodyEnd)
    const groupCount = bodyReader.readVecCount()
    let total = 0
    let overflowed = false
    for (let g = 0; g < groupCount; g++) {
      const localCount = bodyReader.readVarU32()
      const valType = readValType(bodyReader)
      total += localCount
      if (total > MAX_FUNC_LOCALS) {
        if (!overflowed) {
          module.errors.push({
            offset: bodyReader.offset,
            message: `code body ${i} declares more than ${MAX_FUNC_LOCALS} locals (limit exceeded in local group ${g})`
          })
          overflowed = true
        }
      }
      body.localGroups.push({ count: localCount, valType })
    }
    body.totalLocals = Math.min(total, Number.MAX_SAFE_INTEGER)
    if (!body.endsWithEnd) {
      module.errors.push({
        offset: bodyEnd > bodyStart ? bodyEnd - 1 : sizeStart,
        message: `code body ${i} does not end with the END opcode 0x0b (last byte is 0x${bodyEnd > bodyStart ? (reader.peekByteAt(bodyEnd - 1) & 0xff).toString(16).padStart(2, '0') : 'none'})`
      })
    }
    module.codeBodies.push(body)
    reader.seek(bodyEnd)
  }
}

/** Data section: active (offset expr + bytes) and passive (bytes) segments. */
function parseDataSection(reader: WasmReader, module: ParsedWasmModule): void {
  const count = reader.readVecCount()
  for (let i = 0; i < count; i++) {
    const start = reader.offset
    const flags = reader.readVarU32()
    if (flags > 2) {
      throw new WasmParseIssue(
        reader.offset,
        `data segment ${i}: unsupported flags value ${flags} (0-2)`
      )
    }
    const seg: WasmDataSegment = {
      start,
      end: 0,
      flags,
      memoryIndex: null,
      offset: null,
      byteRange: { start: 0, end: 0 },
      byteLength: 0
    }
    if (flags === 2) {
      seg.memoryIndex = reader.readVarU32()
      seg.offset = readConstExpr(reader)
    } else if (flags === 0) {
      seg.memoryIndex = 0
      seg.offset = readConstExpr(reader)
    }
    const byteLen = reader.readVarU32()
    const byteStart = reader.offset
    const byteEnd = byteStart + byteLen
    if (byteEnd > reader.limit) {
      throw new WasmParseIssue(
        byteStart,
        `data segment ${i} declares ${byteLen} payload bytes but only ${reader.limit - byteStart} remain`
      )
    }
    seg.byteRange = { start: byteStart, end: byteEnd }
    seg.byteLength = byteLen
    seg.end = byteEnd
    reader.seek(byteEnd)
    module.dataSegments.push(seg)
  }
}

/** Reads a vector of value types. */
function readValTypeVec(reader: WasmReader, what: string): WasmValType[] {
  const count = reader.readVecCount()
  const out: WasmValType[] = []
  for (let i = 0; i < count; i++) {
    const start = reader.offset
    const b = reader.readU8()
    const name = VALTYPE_NAMES[b]
    if (name === undefined) {
      throw new WasmParseIssue(
        start,
        `${what}[${i}]: malformed value type 0x${b.toString(16).padStart(2, '0')}`
      )
    }
    out.push(name)
  }
  return out
}

/** Reads one value type byte. */
function readValType(reader: WasmReader): WasmValType {
  const start = reader.offset
  const b = reader.readU8()
  const name = VALTYPE_NAMES[b]
  if (name === undefined) {
    throw new WasmParseIssue(start, `malformed value type 0x${b.toString(16).padStart(2, '0')}`)
  }
  return name
}

/** Reads a reference type (funcref or externref). */
function readRefType(reader: WasmReader): WasmRefType {
  const start = reader.offset
  const b = reader.readU8()
  if (b === VALTYPE_CODES.funcref) return 'funcref'
  if (b === VALTYPE_CODES.externref) return 'externref'
  throw new WasmParseIssue(
    start,
    `malformed reference type 0x${b.toString(16).padStart(2, '0')} (expected funcref 0x70 or externref 0x6f)`
  )
}

/** Reads a mutability byte (0 = immutable, 1 = mutable). */
function readMutability(reader: WasmReader): boolean {
  const start = reader.offset
  const b = reader.readU8()
  if (b === 0x00) return false
  if (b === 0x01) return true
  throw new WasmParseIssue(start, `malformed mutability 0x${b.toString(16).padStart(2, '0')} (expected 0x00 or 0x01)`)
}

/** Reads an elemkind byte — only funcref (0x00) exists in the grammar. */
function readElemKind(reader: WasmReader): number {
  const start = reader.offset
  const b = reader.readU8()
  if (b !== 0x00) {
    throw new WasmParseIssue(
      start,
      `malformed elemkind 0x${b.toString(16).padStart(2, '0')} (only 0x00 funcref exists)`
    )
  }
  return b
}

/**
 * Reads the limits production. Flag 0x00 carries a minimum only; flag 0x01 a
 * minimum and a maximum. Any other flag is malformed (the memory64 / threads
 * extensions are out of scope for the sandbox and rejected).
 */
function readLimits(reader: WasmReader): WasmLimits {
  const flagStart = reader.offset
  const flag = reader.readVarU32()
  if (flag !== 0x00 && flag !== 0x01) {
    throw new WasmParseIssue(
      flagStart,
      `malformed limits flag ${flag} (expected 0x00 min-only or 0x01 min+max)`
    )
  }
  const min = reader.readVarU32()
  const max = flag === 0x01 ? reader.readVarU32() : null
  return { flag: flag as 0x00 | 0x01, min, max }
}

/**
 * Reads a constant initializer expression: the const-instruction subset
 * (i32.const, i64.const, f32.const, f64.const, global.get, ref.null,
 * ref.func) terminated by END. Anything else is a parse issue — the grammar
 * admits only this set inside globals, element offsets and data offsets.
 */
function readConstExpr(reader: WasmReader): WasmConstExpr {
  const start = reader.offset
  const instrs: WasmConstInstr[] = []
  for (;;) {
    const opcodeStart = reader.offset
    const opcode = reader.readU8()
    if (opcode === CONST_OPCODE.end) {
      return { start, end: reader.offset, instrs }
    }
    switch (opcode) {
      case CONST_OPCODE.i32Const: {
        const value = reader.readVarS32()
        instrs.push({ opcode, operand: value, raw: null })
        break
      }
      case CONST_OPCODE.i64Const: {
        const value = reader.readVarS64()
        instrs.push({
          opcode,
          operand:
            value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
              ? Number(value)
              : null,
          raw: null
        })
        break
      }
      case CONST_OPCODE.f32Const: {
        const raw = reader.readBytes(4)
        instrs.push({ opcode, operand: null, raw })
        break
      }
      case CONST_OPCODE.f64Const: {
        const raw = reader.readBytes(8)
        instrs.push({ opcode, operand: null, raw })
        break
      }
      case CONST_OPCODE.globalGet: {
        const index = reader.readVarU32()
        instrs.push({ opcode, operand: index, raw: null })
        break
      }
      case CONST_OPCODE.refNull: {
        const heapType = reader.readVarS33()
        if (heapType !== -0x11n && heapType !== -0x10n) {
          throw new WasmParseIssue(
            opcodeStart,
            `ref.null: malformed heap type ${heapType} (expected -0x11 funcref or -0x10 externref)`
          )
        }
        instrs.push({ opcode, operand: Number(heapType), raw: null })
        break
      }
      case CONST_OPCODE.refFunc: {
        const index = reader.readVarU32()
        instrs.push({ opcode, operand: index, raw: null })
        break
      }
      default:
        throw new WasmParseIssue(
          opcodeStart,
          `initializer expression contains non-constant opcode 0x${opcode.toString(16).padStart(2, '0')}`
        )
    }
  }
}

/** An internal, offset-carrying parse failure. */
class WasmParseIssue extends Error {
  readonly offset: number

  constructor(offset: number, message: string) {
    super(message)
    this.name = 'WasmParseIssue'
    this.offset = offset
  }
}

/** Thrown by the reader when bytes run out mid-production. */
class EndOfInput extends Error {
  readonly offset: number

  constructor(offset: number, message: string) {
    super(message)
    this.name = 'EndOfInput'
    this.offset = offset
  }
}

/** Best-effort offset of a caught reader failure. */
function issueOffset(e: unknown): number {
  if (e instanceof WasmParseIssue || e instanceof EndOfInput) return e.offset
  return 0
}

/** Best-effort message of a caught reader failure. */
function issueMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/**
 * A cursor over the module bytes, bounded by a limit. Reads are bounds
 * checked; every failure throws `EndOfInput` (underrun) or `WasmParseIssue`
 * (malformed content), which the section loop converts into recorded
 * issues without losing the section boundary.
 */
class WasmReader {
  readonly limit: number
  readonly #bytes: Uint8Array
  #offset: number
  readonly #issues: WasmIssue[]

  constructor(bytes: Uint8Array, offset: number, limit: number, issues: WasmIssue[]) {
    this.#bytes = bytes
    this.#offset = offset
    this.limit = limit
    this.#issues = issues
  }

  get offset(): number {
    return this.#offset
  }

  /** Bounded view sharing the same byte array and issue sink. */
  sub(limit: number): WasmReader {
    const bounded = Math.min(Math.max(limit, this.#offset), this.limit)
    return new WasmReader(this.#bytes, this.#offset, bounded, this.#issues)
  }

  seek(offset: number): void {
    this.#offset = Math.min(Math.max(offset, 0), this.limit)
  }

  remaining(): number {
    return this.limit - this.#offset
  }

  readU8(): number {
    if (this.#offset >= this.limit) {
      throw new EndOfInput(this.#offset, `expected 1 byte, ${this.remaining()} remain`)
    }
    return this.#bytes[this.#offset++] as number
  }

  /** Reads the byte at an absolute offset without consuming it. */
  peekByteAt(offset: number): number {
    if (offset < 0 || offset >= this.#bytes.byteLength) return -1
    return this.#bytes[offset] as number
  }

  readBytes(n: number): Uint8Array {
    if (n < 0 || this.#offset + n > this.limit) {
      throw new EndOfInput(this.#offset, `expected ${n} bytes, ${this.remaining()} remain`)
    }
    const out = this.#bytes.subarray(this.#offset, this.#offset + n)
    this.#offset += n
    return out
  }

  /**
   * Unsigned LEB128, capped at ceil(32/7) = 5 bytes. The final byte may not
   * carry bits beyond the 32nd — the spec calls that "integer too large",
   * and encodings still continuing after 5 bytes "integer representation
   * too long".
   */
  readVarU32(): number {
    let result = 0
    let shift = 0
    const start = this.#offset
    for (let i = 0; i < 5; i++) {
      const b = this.readU8()
      const bits = b & 0x7f
      if (i === 4 && (b & 0xf0) !== 0) {
        this.#issues.push({
          offset: start,
          message: `integer too large: u32 LEB128 at offset ${start} sets bits beyond 32 (final byte 0x${b.toString(16).padStart(2, '0')})`
        })
        throw new WasmParseIssue(start, 'integer too large: u32 LEB128 sets bits beyond 32')
      }
      result |= bits << shift
      if ((b & 0x80) === 0) return result >>> 0
      shift += 7
    }
    throw new WasmParseIssue(
      start,
      `integer representation too long: u32 LEB128 at offset ${start} still continues after 5 bytes`
    )
  }

  /**
   * Signed LEB128 for i32 constants: at most 5 bytes, sign-extended into the
   * 32-bit window.
   */
  readVarS32(): number {
    return Number(BigInt.asIntN(32, this.readVarSigned(32, 5)))
  }

  /** Signed LEB128 for heap types (s33): at most 5 bytes. */
  readVarS33(): bigint {
    return BigInt.asIntN(33, this.readVarSigned(33, 5))
  }

  /** Signed LEB128 for i64 constants: at most 10 bytes. */
  readVarS64(): bigint {
    return BigInt.asIntN(64, this.readVarSigned(64, 10))
  }

  /**
   * The shared signed-LEB128 core. `widthBits` is the integer width being
   * decoded and `maxBytes` the byte cap (ceil(width/7) with one padding
   * byte per the spec's grammar). On the final byte, every payload bit
   * beyond the type width must be a copy of the sign bit — the spec's
   * sign-extension rule — and violations are "integer too large".
   */
  readVarSigned(widthBits: 32 | 33 | 64, maxBytes: number): bigint {
    const start = this.#offset
    let result = 0n
    let shift = 0n
    for (let i = 0; i < maxBytes; i++) {
      const b = this.readU8()
      const payload = b & 0x7f
      result |= BigInt(payload) << shift
      shift += 7n
      if ((b & 0x80) === 0) {
        if (b & 0x40) {
          // The sign bit of the final byte extends the value negative.
          result -= 1n << shift
        }
        // Sign-extension check: the payload bits that lie beyond the type
        // width must all equal the value's sign bit (bit widthBits-1).
        const usedInByte = widthBits - Number(shift) + 7 // meaningful bits in this byte
        if (usedInByte < 7) {
          const signBit = (payload >> (usedInByte - 1)) & 1
          const unusedMask = ((1 << (7 - usedInByte)) - 1) << usedInByte
          const unused = payload & unusedMask
          const expected = signBit === 1 ? unusedMask : 0
          if (unused !== expected) {
            throw new WasmParseIssue(
              start,
              `integer too large: signed LEB128 at offset ${start} carries bits beyond the ${widthBits}-bit width`
            )
          }
        }
        return BigInt.asIntN(widthBits, result)
      }
      if (i === maxBytes - 1) {
        throw new WasmParseIssue(
          start,
          `integer representation too long: signed LEB128 at offset ${start} still continues after ${maxBytes} bytes`
        )
      }
    }
    // Unreachable: the loop either returns or throws on its final iteration.
    throw new WasmParseIssue(start, 'integer representation too long (signed LEB128)')
  }

  /**
   * Reads a length-prefixed UTF-8 name. The bytes are strictly validated:
   * a decode failure (overlong, surrogate or truncated sequence) is a
   * parse issue, matching the spec's `utf8-err` rejection.
   */
  readName(): { value: string; start: number; end: number } {
    const start = this.#offset
    const len = this.readVarU32()
    if (len > MAX_NAME_BYTES) {
      throw new WasmParseIssue(
        start,
        `name of ${len} bytes exceeds the ${MAX_NAME_BYTES}-byte sandbox limit`
      )
    }
    const raw = this.readBytes(len)
    try {
      return { value: decodeUtf8(raw), start, end: this.#offset }
    } catch {
      throw new WasmParseIssue(
        start,
        `malformed UTF-8 encoding in name (offset ${start}, ${len} bytes)`
      )
    }
  }

  /**
   * Reads a vector count with a sanity bound: a vector can never have more
   * entries than there are bytes left (every entry needs at least one
   * byte), so absurd counts fail immediately instead of turning into
   * multi-gigabyte allocations.
   */
  readVecCount(): number {
    const start = this.#offset
    const count = this.readVarU32()
    if (count > this.remaining()) {
      throw new WasmParseIssue(
        start,
        `vector count ${count} exceeds the ${this.remaining()} remaining bytes (each entry needs at least one byte)`
      )
    }
    return count
  }
}

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

/** Strict UTF-8 decode; throws on malformed sequences. */
function decodeUtf8(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes)
}

/** Serialize an issue for reports: `offset N: message`. */
export function formatIssue(issue: WasmIssue): string {
  if (issue.message.startsWith('offset ')) return issue.message
  return `offset ${issue.offset}: ${issue.message}`
}
