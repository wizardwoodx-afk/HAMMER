/**
 * SelfImpulse — the sandbox WebAssembly spec-conformance validator.
 *
 * The parser (`@main/sandbox/wasm-parser`) turns raw bytes into a structured
 * module; this file performs the cross-section conformance checks the
 * WebAssembly spec demands of a *valid* module and produces the wire
 * `WasmReport` both the renderer console and the audit journal consume:
 *
 * - the function section and the code section must agree on their counts
 *   (a module whose functions are all imported has neither section);
 * - every function's type index, and every import's func type index, must
 *   exist in the type section;
 * - every code body's frame — the params of its type plus its declared
 *   locals — must stay within the sandbox's local-count limit, and the body
 *   must be present, exactly consumed and END-terminated (the parser
 *   enforces the byte-level rules; the validator re-asserts them against
 *   the parse product so a hand-rolled parse result cannot skip them);
 * - export names must be unique, and the export/import indices must point
 *   at real functions, tables, memories and globals;
 * - table and memory limits must satisfy min <= max, memories must not
 *   exceed the 4 GiB / 65,536-page ceiling, and a module may not define or
 *   import more than one table or more than one memory (the MVP rule the
 *   sandbox pins);
 * - the start function must exist and have type [] -> [];
 * - active element segments need an existing table and a constant offset
 *   expression, and every funcidx they list must exist;
 * - the data count section, when present, must equal the number of data
 *   segments;
 * - global initializers must be constant expressions whose `global.get`
 *   operands reference *imported immutable* globals only (the MVP const
 *   rule), and whose `ref.func` operands reference existing functions.
 *
 * The report's `digest` is the SHA-256 of the exact input bytes, so a report
 * is forever attributable to one module. `valid` is true only when the
 * module parsed without fatal errors and every check above passed.
 *
 * Node builtins only.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { WasmReport } from '@shared/sovereign'
import { SelfImpulseError } from '../sovereign-support/contracts'
import {
  MAX_FUNC_LOCALS,
  formatIssue,
  parseWasmModule,
  type ParsedWasmModule,
  type WasmLimits
} from './wasm-parser'

/** The spec's hard memory ceiling: 2^16 pages of 64 KiB = 4 GiB. */
export const MAX_MEMORY_PAGES = 65_536

/** Frames larger than this draw a warning even though the hard limit is 50k. */
export const LARGE_FRAME_WARN_THRESHOLD = 10_000

/** The conformance verdict for one module. */
export interface ValidationOutcome extends WasmReport {
  /** The parsed module the checks ran against (structured, byte-ranged). */
  parsed: ParsedWasmModule
}

/**
 * Parse and fully validate a WebAssembly module, returning the wire report
 * plus the structured parse product. Never throws for module content — every
 * defect lands in `errors` and flips `valid` to false.
 */
export function validateWasmModule(bytes: Uint8Array): ValidationOutcome {
  const parsed = parseWasmModule(bytes)
  const errors: string[] = []
  const warnings: string[] = []
  for (const issue of parsed.errors) errors.push(formatIssue(issue))
  for (const issue of parsed.warnings) warnings.push(formatIssue(issue))
  const check = new ConformanceChecker(parsed, errors, warnings)
  check.runAll()
  return {
    digest: sha256Hex(bytes),
    sections: parsed.sections.map((s) => ({
      id: s.id,
      name: s.name,
      start: s.start,
      end: s.end
    })),
    imports: parsed.imports.map((imp) => ({
      module: imp.module,
      field: imp.field,
      kind: imp.kind
    })),
    errors,
    warnings,
    valid: errors.length === 0,
    parsed
  }
}

/**
 * Read a `.wasm` file from disk and validate it. I/O failures surface as
 * `INVALID_INPUT`/`INTERNAL` errors, never as a clean report — a module
 * that could not be read has no verdict.
 */
export async function validateWasmFile(filePath: string): Promise<ValidationOutcome> {
  let bytes: Buffer
  try {
    bytes = await readFile(filePath)
  } catch (e) {
    throw new SelfImpulseError('INVALID_INPUT', `wasm: cannot read module at ${filePath}: ${e instanceof Error ? e.message : String(e)}`)
  }
  return validateWasmModule(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
}

/** SHA-256 hex digest of the exact input bytes. */
function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * The cross-section conformance rules. Each check appends to the shared
 * error/warning lists; all checks run (a module gets its full defect list in
 * one pass, not just the first).
 */
class ConformanceChecker {
  readonly #parsed: ParsedWasmModule
  readonly #errors: string[]
  readonly #warnings: string[]

  constructor(parsed: ParsedWasmModule, errors: string[], warnings: string[]) {
    this.#parsed = parsed
    this.#errors = errors
    this.#warnings = warnings
  }

  /** Runs every conformance rule in a stable order. */
  runAll(): void {
    this.#checkFunctionCodeCount()
    this.#checkTypeIndexBounds()
    this.#checkCodeBodyFrames()
    this.#checkExportNames()
    this.#checkExportIndices()
    this.#checkLimits()
    this.#checkSingleTableAndMemory()
    this.#checkStartFunction()
    this.#checkElementSegments()
    this.#checkDataSegments()
    this.#checkDataCount()
    this.#checkGlobalInitializers()
    this.#checkLints()
  }

  /** Total functions: imported plus locally defined. */
  #totalFuncs(): number {
    return this.#importedCount('func') + this.#parsed.functionTypeIndices.length
  }

  /** Number of imports of a given kind. */
  #importedCount(kind: 'func' | 'table' | 'memory' | 'global'): number {
    let n = 0
    for (const imp of this.#parsed.imports) if (imp.kind === kind) n++
    return n
  }

  /** Type index of function #index (imports first, then locals). */
  #funcTypeIndex(index: number): number | null {
    const imported = this.#importedCount('func')
    if (index < imported) {
      let seen = 0
      for (const imp of this.#parsed.imports) {
        if (imp.kind !== 'func') continue
        if (seen === index) return imp.funcTypeIndex
        seen++
      }
      return null
    }
    const local = index - imported
    if (local < 0 || local >= this.#parsed.functionTypeIndices.length) return null
    return this.#parsed.functionTypeIndices[local] ?? null
  }

  /**
   * The function section and the code section are two halves of one list:
   * both present with equal counts, or both absent (an import-only module).
   */
  #checkFunctionCodeCount(): void {
    const hasFunctions = this.#parsed.functionTypeIndices.length > 0
    const hasCodeSection = this.#parsed.sections.some((s) => s.id === 10)
    const codeCount = this.#parsed.codeBodies.length
    if (hasFunctions !== hasCodeSection || this.#parsed.functionTypeIndices.length !== codeCount) {
      this.#errors.push(
        `function/code section mismatch: the function section declares ${this.#parsed.functionTypeIndices.length} function(s) but the code section carries ${codeCount} body(ies) — both counts must agree, or both sections must be absent when every function is imported`
      )
    }
  }

  /** Every function type index must land inside the type section. */
  #checkTypeIndexBounds(): void {
    const typeCount = this.#parsed.types.length
    let seen = 0
    for (const imp of this.#parsed.imports) {
      if (imp.kind !== 'func') continue
      const idx = imp.funcTypeIndex
      if (idx === null || idx >= typeCount) {
        this.#errors.push(
          `imported func #${seen} (${imp.module}.${imp.field}): type index ${idx} is out of range (the type section has ${typeCount} entries)`
        )
      }
      seen++
    }
    for (let i = 0; i < this.#parsed.functionTypeIndices.length; i++) {
      const idx = this.#parsed.functionTypeIndices[i] as number
      if (idx >= typeCount) {
        this.#errors.push(
          `function #${i}: type index ${idx} is out of range (the type section has ${typeCount} entries)`
        )
      }
    }
  }

  /**
   * Every body's frame — the params demanded by its type plus the locals it
   * declares — must be well-formed and inside the sandbox limit, and the
   * body must be exactly consumed and END-terminated.
   */
  #checkCodeBodyFrames(): void {
    for (const body of this.#parsed.codeBodies) {
      const typeIndex = this.#parsed.functionTypeIndices[body.index] ?? null
      let params = 0
      if (typeIndex !== null && typeIndex < this.#parsed.types.length) {
        params = (this.#parsed.types[typeIndex] as { params: unknown[] }).params.length
      }
      const frame = params + body.totalLocals
      if (body.totalLocals > MAX_FUNC_LOCALS || frame > MAX_FUNC_LOCALS) {
        this.#errors.push(
          `code body ${body.index}: frame of ${params} param(s) + ${body.totalLocals} local(s) exceeds the ${MAX_FUNC_LOCALS} local limit`
        )
      } else if (frame > LARGE_FRAME_WARN_THRESHOLD) {
        this.#warnings.push(
          `code body ${body.index}: unusually large frame (${params} params + ${body.totalLocals} locals)`
        )
      }
      if (!body.endsWithEnd) {
        this.#errors.push(
          `code body ${body.index}: truncated body — the instruction stream does not terminate with the END opcode`
        )
      }
      if (body.declaredSize === 0) {
        this.#errors.push(`code body ${body.index}: empty body (at least the END opcode is required)`)
      }
    }
  }

  /** Export names must be unique; UTF-8 validity is a parse-time rule. */
  #checkExportNames(): void {
    const seen = new Set<string>()
    for (const exp of this.#parsed.exports) {
      if (seen.has(exp.name)) {
        this.#errors.push(`duplicate export name "${exp.name}"`)
      }
      seen.add(exp.name)
    }
  }

  /** Export indices must point at real entities (imports included). */
  #checkExportIndices(): void {
    const funcs = this.#totalFuncs()
    const tables = this.#importedCount('table') + this.#parsed.tables.length
    const memories = this.#importedCount('memory') + this.#parsed.memories.length
    const globals = this.#importedCount('global') + this.#parsed.globals.length
    for (const exp of this.#parsed.exports) {
      switch (exp.kind) {
        case 'func':
          if (exp.index >= funcs) {
            this.#errors.push(
              `export "${exp.name}": func index ${exp.index} is out of range (the module has ${funcs} function(s))`
            )
          }
          break
        case 'table':
          if (exp.index >= tables) {
            this.#errors.push(
              `export "${exp.name}": table index ${exp.index} is out of range (the module has ${tables} table(s))`
            )
          }
          break
        case 'memory':
          if (exp.index >= memories) {
            this.#errors.push(
              `export "${exp.name}": memory index ${exp.index} is out of range (the module has ${memories} memorie(s))`
            )
          }
          break
        case 'global':
          if (exp.index >= globals) {
            this.#errors.push(
              `export "${exp.name}": global index ${exp.index} is out of range (the module has ${globals} global(s))`
            )
          }
          break
      }
    }
  }

  /** min <= max everywhere; memories within the page ceiling. */
  #checkLimits(): void {
    const allLimits: Array<{ what: string; limits: WasmLimits }> = []
    let seen = 0
    for (const imp of this.#parsed.imports) {
      if (imp.kind === 'memory' && imp.memoryLimits) {
        allLimits.push({ what: `imported memory #${seen} (${imp.module}.${imp.field})`, limits: imp.memoryLimits })
      } else if (imp.kind === 'table' && imp.table) {
        allLimits.push({ what: `imported table #${seen} (${imp.module}.${imp.field})`, limits: imp.table.limits })
      }
      seen++
    }
    this.#parsed.memories.forEach((limits, i) => {
      allLimits.push({ what: `memory #${i}`, limits })
    })
    this.#parsed.tables.forEach((table, i) => {
      allLimits.push({ what: `table #${i}`, limits: table.limits })
    })
    for (const entry of allLimits) {
      const { what, limits } = entry
      if (limits.max !== null && limits.min > limits.max) {
        this.#errors.push(`${what}: minimum ${limits.min} exceeds maximum ${limits.max}`)
      }
      if (what.includes('memory')) {
        if (limits.min > MAX_MEMORY_PAGES) {
          this.#errors.push(`${what}: minimum ${limits.min} pages exceeds the ${MAX_MEMORY_PAGES}-page (4 GiB) ceiling`)
        }
        if (limits.max !== null && limits.max > MAX_MEMORY_PAGES) {
          this.#errors.push(`${what}: maximum ${limits.max} pages exceeds the ${MAX_MEMORY_PAGES}-page (4 GiB) ceiling`)
        }
      }
    }
  }

  /** The MVP rule: at most one table and one memory, imports included. */
  #checkSingleTableAndMemory(): void {
    const tables = this.#importedCount('table') + this.#parsed.tables.length
    const memories = this.#importedCount('memory') + this.#parsed.memories.length
    if (tables > 1) {
      this.#errors.push(`the module defines or imports ${tables} tables; at most one is allowed`)
    }
    if (memories > 1) {
      this.#errors.push(`the module defines or imports ${memories} memories; at most one is allowed`)
    }
  }

  /** The start function must exist and have type [] -> []. */
  #checkStartFunction(): void {
    if (this.#parsed.start === null) return
    const idx = this.#parsed.start
    const funcs = this.#totalFuncs()
    if (idx >= funcs) {
      this.#errors.push(
        `start function index ${idx} is out of range (the module has ${funcs} function(s))`
      )
      return
    }
    const typeIndex = this.#funcTypeIndex(idx)
    if (typeIndex === null || typeIndex >= this.#parsed.types.length) {
      this.#errors.push(`start function ${idx}: type index could not be resolved`)
      return
    }
    const type = this.#parsed.types[typeIndex]
    if (type && (type.params.length !== 0 || type.results.length !== 0)) {
      this.#errors.push(
        `start function must have type [] -> [] but has [${type.params.join(', ')}] -> [${type.results.join(', ')}]`
      )
    }
  }

  /**
   * Active element segments need a table and a constant offset expression;
   * every listed funcidx must exist; expression-shaped elements must be
   * single ref.func / ref.null constants.
   */
  #checkElementSegments(): void {
    const funcs = this.#totalFuncs()
    const tables = this.#importedCount('table') + this.#parsed.tables.length
    this.#parsed.elements.forEach((seg, i) => {
      const active = (seg.flags & 0x01) === 0
      if (active) {
        const tableIndex = seg.tableIndex ?? 0
        if (tables === 0) {
          this.#errors.push(`element segment ${i}: active segment but the module has no table`)
        } else if (tableIndex >= tables) {
          this.#errors.push(
            `element segment ${i}: table index ${tableIndex} is out of range (the module has ${tables} table(s))`
          )
        }
        if (seg.offset === null) {
          this.#errors.push(`element segment ${i}: active segment without a constant offset expression`)
        }
      }
      for (const funcIndex of seg.funcIndices) {
        if (funcIndex >= funcs) {
          this.#errors.push(
            `element segment ${i}: func index ${funcIndex} is out of range (the module has ${funcs} function(s))`
          )
        }
      }
      for (const expr of seg.exprs) {
        if (expr.instrs.length !== 1) {
          this.#errors.push(
            `element segment ${i}: element expressions must be single ref.func or ref.null constants`
          )
          continue
        }
        const instr = expr.instrs[0] as { opcode: number; operand: number | null }
        if (instr.opcode === 0xd2) {
          // ref.func — the index must be a real function.
          if ((instr.operand ?? 0) >= funcs) {
            this.#errors.push(
              `element segment ${i}: ref.func index ${instr.operand} is out of range (the module has ${funcs} function(s))`
            )
          }
        } else if (instr.opcode !== 0xd0) {
          this.#errors.push(
            `element segment ${i}: element expression uses non-reference opcode 0x${instr.opcode.toString(16).padStart(2, '0')}`
          )
        }
      }
    })
  }

  /** Active data segments need an existing memory and const offsets. */
  #checkDataSegments(): void {
    const memories = this.#importedCount('memory') + this.#parsed.memories.length
    this.#parsed.dataSegments.forEach((seg, i) => {
      const active = seg.flags === 0 || seg.flags === 2
      if (!active) return
      if (memories === 0) {
        this.#errors.push(`data segment ${i}: active segment but the module has no memory`)
        return
      }
      const memoryIndex = seg.memoryIndex ?? 0
      if (memoryIndex >= memories) {
        this.#errors.push(
          `data segment ${i}: memory index ${memoryIndex} is out of range (the module has ${memories} memorie(s))`
        )
      }
      if (seg.offset === null) {
        this.#errors.push(`data segment ${i}: active segment without a constant offset expression`)
      }
    })
  }

  /** The data count section must match the actual segment count. */
  #checkDataCount(): void {
    if (this.#parsed.dataCount === null) return
    if (this.#parsed.dataCount !== this.#parsed.dataSegments.length) {
      this.#errors.push(
        `data count section declares ${this.#parsed.dataCount} segment(s) but the data section carries ${this.#parsed.dataSegments.length}`
      )
    }
  }

  /**
   * Global initializers may only be constants, and `global.get` may only
   * reference *imported immutable* globals — the MVP const-expression rule.
   * `ref.func` operands must be real functions.
   */
  #checkGlobalInitializers(): void {
    const funcs = this.#totalFuncs()
    const importedGlobals = this.#parsed.imports.filter((i) => i.kind === 'global')
    for (let i = 0; i < this.#parsed.globals.length; i++) {
      const global = this.#parsed.globals[i] as { init: { instrs: Array<{ opcode: number; operand: number | null }> } }
      for (const instr of global.init.instrs) {
        if (instr.opcode === 0x23) {
          // global.get: only imported, immutable globals are const.
          const index = instr.operand ?? 0
          if (index >= importedGlobals.length) {
            this.#errors.push(
              `global ${i}: initializer global.get ${index} does not reference an imported global (only imported globals are allowed in constant expressions)`
            )
          } else {
            const target = importedGlobals[index]
            if (target && target.globalType && target.globalType.mutable) {
              this.#errors.push(
                `global ${i}: initializer global.get ${index} references the imported global ${target.module}.${target.field}, which is mutable — constant expressions may only read immutable globals`
              )
            }
          }
        } else if (instr.opcode === 0xd2) {
          const index = instr.operand ?? 0
          if (index >= funcs) {
            this.#errors.push(
              `global ${i}: initializer ref.func ${index} is out of range (the module has ${funcs} function(s))`
            )
          }
        }
      }
    }
  }

  /** Advisory lints that never flip `valid` on their own. */
  #checkLints(): void {
    if (this.#parsed.exports.length === 0 && !this.#parsed.fatal) {
      this.#warnings.push('module exports nothing — it cannot be instantiated usefully')
    }
    const customNames = new Map<string, number>()
    for (const custom of this.#parsed.customs) {
      const n = (customNames.get(custom.name) ?? 0) + 1
      customNames.set(custom.name, n)
    }
    for (const [name, n] of customNames) {
      if (n > 1) {
        this.#warnings.push(`${n} custom sections share the name "${name}" (toolchains assume uniqueness)`)
      }
    }
  }
}
