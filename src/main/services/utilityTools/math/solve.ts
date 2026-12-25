import { z } from 'zod'
import { defineTool, toolResultError } from '../../../agent/tools/types'

const MAX_EQUATIONS = 10
const MIN_VARS = 2
const MAX_VARS = 6
const EPSILON = 1e-9

interface ParsedEquation {
  readonly coefficients: Readonly<Record<string, number>>
  readonly constant: number
  readonly raw: string
}

type Term = { readonly ok: true; readonly variable: string | null; readonly coefficient: number }
  | { readonly ok: false; readonly reason: string }

function parseTerm(chunk: string, vars: ReadonlySet<string>): Term {
  if (chunk === '' || chunk === '+' || chunk === '-') return { ok: false, reason: `empty term "${chunk}"` }
  const match = /^([+-]?)(\d+(?:\.\d+)?)?\*?([A-Za-z]\w*)?$/.exec(chunk)
  if (match === null) {
    return { ok: false, reason: `term "${chunk}" is not linear` }
  }
  const sign = match[1] === '-' ? -1 : 1
  const digits = match[2] !== undefined ? Number(match[2]) : 1
  const name = match[3] ?? null
  if (!Number.isFinite(digits)) return { ok: false, reason: `coefficient in "${chunk}" is not finite` }
  if (name !== null && !vars.has(name)) return { ok: false, reason: `unknown variable "${name}"` }
  return { ok: true, variable: name, coefficient: sign * digits }
}

function termChunks(side: string): string[] {
  const spaced = side.replace(/\s+/g, '')
  return spaced.match(/[+-]?[^+-]+/g) ?? []
}

function parseEquation(equation: string, vars: ReadonlySet<string>): ParsedEquation {
  const text = equation.trim()
  const parts = text.split('=')
  if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined || parts[0].trim() === '' || parts[1].trim() === '') {
    throw new Error(`"${equation}" must contain exactly one '=' with terms on both sides`)
  }
  const coefficients: Record<string, number> = {}
  for (const name of vars) coefficients[name] = 0
  let constant = 0

  for (const [sideIndex, side] of parts.entries()) {
    const sign = sideIndex === 0 ? 1 : -1
    for (const chunk of termChunks(side)) {
      const term = parseTerm(chunk, vars)
      if (!term.ok) throw new Error(`${term.reason} in "${equation}"`)
      if (term.variable === null) {
        constant -= sign * term.coefficient
      } else {
        coefficients[term.variable] = (coefficients[term.variable] ?? 0) + sign * term.coefficient
      }
    }
  }
  return { coefficients, constant, raw: text }
}

function round(v: number): number {
  const r = Number(v.toFixed(6))
  return r === 0 ? 0 : r
}

function countPivots(matrix: readonly (readonly number[])[], n: number): number {
  let rank = 0
  for (const row of matrix) {
    if (row.slice(0, n).some((v) => Math.abs(v) >= EPSILON)) rank++
  }
  return rank
}

function eliminate(matrix: number[][], n: number, varNames: readonly string[], steps: string[]): void {
  const rows = matrix.length
  let pivotRow = 0
  for (let col = 0; col < n && pivotRow < rows; col++) {
    let best = pivotRow
    let bestAbs = Math.abs(matrix[pivotRow]?.[col] ?? 0)
    for (let r = pivotRow + 1; r < rows; r++) {
      const value = Math.abs(matrix[r]?.[col] ?? 0)
      if (value > bestAbs) {
        best = r
        bestAbs = value
      }
    }
    if (bestAbs < EPSILON) {
      steps.push(`column ${varNames[col] ?? col}: no nonzero pivot — variable is free`)
      continue
    }
    if (best !== pivotRow) {
      const tmp = matrix[pivotRow]
      matrix[pivotRow] = matrix[best] as number[]
      matrix[best] = tmp as number[]
      steps.push(`swap R${pivotRow + 1} with R${best + 1} (partial pivot on ${varNames[col] ?? col})`)
    }
    const pivot = matrix[pivotRow]?.[col] ?? 0
    for (let r = pivotRow + 1; r < rows; r++) {
      const factor = (matrix[r]?.[col] ?? 0) / pivot
      if (Math.abs(factor) < EPSILON) continue
      for (let c = col; c <= n; c++) {
        const target = matrix[r]
        const source = matrix[pivotRow]
        if (target !== undefined && source !== undefined) {
          target[c] = (target[c] ?? 0) - factor * (source[c] ?? 0)
        }
      }
      steps.push(`R${r + 1} -= (${round(factor)}) R${pivotRow + 1}`)
    }
    pivotRow++
  }
}

export type SolveStatus = 'unique' | 'none' | 'infinite'

export interface SolveOutcome {
  readonly status: SolveStatus
  readonly solution: Readonly<Record<string, number>> | null
  readonly freeVariables: readonly string[]
  readonly rank: number
  readonly unknowns: number
  readonly steps: readonly string[]
}

export function solveLinear(matrix: number[][], varNames: readonly string[]): SolveOutcome {
  const steps: string[] = []
  const n = varNames.length
  const rows = matrix.length
  eliminate(matrix, n, varNames, steps)

  for (let r = 0; r < rows; r++) {
    const row = matrix[r] ?? []
    const coeffsZero = row.slice(0, n).every((v) => Math.abs(v) < EPSILON)
    const rhs = row[n] ?? 0
    if (coeffsZero && Math.abs(rhs) >= EPSILON) {
      steps.push(`R${r + 1} reduces to 0 = ${round(rhs)} — inconsistent system`)
      return { status: 'none', solution: null, freeVariables: [], rank: countPivots(matrix, n), unknowns: n, steps }
    }
  }

  const rank = countPivots(matrix, n)
  if (rank < n) {
    const free = varNames.slice(rank)
    steps.push(`rank ${rank} < ${n} unknowns — infinitely many solutions (${free.join(', ')} free)`)
    return { status: 'infinite', solution: null, freeVariables: free, rank, unknowns: n, steps }
  }

  const solution: Record<string, number> = {}
  for (let r = rank - 1; r >= 0; r--) {
    const row = matrix[r] ?? []
    let sum = row[n] ?? 0
    let pivotCol = -1
    for (let c = 0; c < n; c++) {
      const value = row[c] ?? 0
      if (Math.abs(value) >= EPSILON && pivotCol === -1) pivotCol = c
      else if (pivotCol !== -1 && c > pivotCol && Math.abs(value) >= EPSILON) {
        sum -= value * (solution[varNames[c] ?? ''] ?? 0)
      }
    }
    const pivotValue = row[pivotCol] ?? 1
    const name = varNames[pivotCol] ?? `x${pivotCol + 1}`
    solution[name] = round(sum / pivotValue)
    steps.push(`back-substitute: ${name} = ${solution[name]}`)
  }
  steps.push(`rank ${rank} = ${n} unknowns — unique solution`)
  return { status: 'unique', solution, freeVariables: [], rank, unknowns: n, steps }
}

function deriveVariables(equations: readonly string[]): string[] {
  const found = new Set<string>()
  for (const eq of equations) {
    const tokens = eq.match(/[A-Za-z]\w*/g)
    if (tokens !== null) for (const token of tokens) found.add(token)
  }
  return Array.from(found).sort()
}

export function solveLinearSystem(equations: readonly string[], variables?: readonly string[]): SolveOutcome {
  if (equations.length === 0) throw new Error('equations must be a non-empty array')
  if (equations.length > MAX_EQUATIONS) throw new Error(`equations is capped at ${MAX_EQUATIONS} rows`)
  for (const eq of equations) {
    if (eq.trim() === '') throw new Error('every equation must be a non-empty string')
  }

  let varNames: readonly string[]
  if (variables !== undefined) {
    if (variables.length < MIN_VARS || variables.length > MAX_VARS) {
      throw new Error(`the system needs ${MIN_VARS}-${MAX_VARS} unknowns`)
    }
    for (const name of variables) {
      if (!/^[A-Za-z]\w*$/.test(name)) throw new Error(`invalid variable name "${name}"`)
    }
    if (new Set(variables).size !== variables.length) throw new Error('variable names must be unique')
    varNames = variables
  } else {
    varNames = deriveVariables(equations)
    if (varNames.length < MIN_VARS || varNames.length > MAX_VARS) {
      throw new Error(`derived unknowns [${varNames.join(', ')}] are out of the ${MIN_VARS}-${MAX_VARS} range`)
    }
  }

  const varSet = new Set<string>(varNames)
  const matrix: number[][] = []
  for (const eq of equations) {
    const parsed = parseEquation(eq, varSet)
    matrix.push(varNames.map((name) => parsed.coefficients[name] ?? 0).concat(parsed.constant))
  }
  return solveLinear(matrix, varNames)
}

export const solveTool = defineTool({
  name: 'utility_solve',
  title: 'Linear solver',
  description:
    'Solve a linear system from equation strings. Parses signed terms into an augmented matrix, runs Gaussian ' +
    'elimination with partial pivoting, and reports a unique solution, no solution, or infinite solutions with free variables.',
  schema: z.object({
    equations: z.array(z.string().min(1)).min(1).max(MAX_EQUATIONS)
      .describe('Linear equations such as "2x + 3y = 12".'),
    variables: z.array(z.string().regex(/^[A-Za-z]\w*$/)).optional()
      .describe('Variable names in column order; derived from the equations when absent.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const outcome = solveLinearSystem(args.equations, args.variables)
      const lines = [`status: ${outcome.status}`, `unknowns: ${outcome.unknowns}, rank: ${outcome.rank}`]
      if (outcome.solution !== null) {
        for (const [name, value] of Object.entries(outcome.solution)) lines.push(`${name} = ${value}`)
      }
      if (outcome.freeVariables.length > 0) lines.push(`free: ${outcome.freeVariables.join(', ')}`)
      lines.push(...outcome.steps)
      return { content: lines.join('\n') }
    } catch (error) {
      return toolResultError(error)
    }
  }
})
