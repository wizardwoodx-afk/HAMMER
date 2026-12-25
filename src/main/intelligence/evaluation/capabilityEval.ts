/**
 * Capability-level behavioural evaluation.
 *
 * Deterministic only - there is no model judge. A case states, for one request
 * in one mode, which capability ids a registry is expected to select and which
 * it must never select; the harness compares the registry's selection with that
 * expectation. A prohibited id can never also be expected (such a case is
 * refused), so an activated prohibited id is reported as a false positive.
 *
 * Three metrics are aggregated per configuration:
 *
 * - `activationAccuracy`: cases whose selected id set equals the expected set.
 * - `incorrectActivationRate`: cases with at least one false positive or false
 *   negative - the complement of activation accuracy, named separately because
 *   the directive reports it as its own rate.
 * - `contextSelectionAccuracy`: of the cases that expect at least one id, the
 *   fraction where every expected id is selected and no unexpected id is
 *   ranked before an expected one.
 *
 * `compareConfigurations` runs the same cases against a baseline and a
 * candidate registry and flags every case that passed in the baseline and
 * fails in the candidate as a regression. The directive's A/E comparison is
 * the degenerate case: A is an empty registry (no capabilities), E the
 * complete one.
 *
 * The harness is registry-agnostic: anything with a `select(context)` method
 * works (`CapabilityRegistry` satisfies this structurally), so tests use fake
 * capabilities with fake ids. Selector exceptions propagate unchanged - they
 * are not behaviour failures.
 */
import type { CapabilityContext, CapabilityMode } from '../capability'

/** Anything that selects capabilities for a context; `CapabilityRegistry` satisfies this. */
export interface CapabilitySelector {
  select(context: CapabilityContext): ReadonlyArray<{ id: string }>
}

/** One expectation: what should (and must not) activate for a request. */
export interface ActivationCase {
  id: string
  requestText: string
  mode: CapabilityMode
  expectedCapabilityIds: string[]
  prohibitedCapabilityIds?: string[]
}

export interface ActivationCaseResult {
  id: string
  /** Selected ids in registry order, deduplicated. */
  selected: string[]
  /** True when the selected set equals the expected set (ranking is a metric, not part of ok). */
  ok: boolean
  /** Selected ids that were not expected (includes activated prohibited ids). */
  falsePositives: string[]
  /** Expected ids that were not selected. */
  falseNegatives: string[]
}

export interface ActivationMetrics {
  cases: number
  /** Cases with `ok`. */
  passed: number
  /** passed / cases. */
  activationAccuracy: number
  /** Cases with any false positive or false negative / cases. */
  incorrectActivationRate: number
  /** Cases whose expected ids were ranked first / cases that expect at least one id. */
  contextSelectionAccuracy: number
  /** Denominator of `contextSelectionAccuracy`: cases expecting at least one id. */
  contextCases: number
}

export interface ActivationReport {
  results: ActivationCaseResult[]
  metrics: ActivationMetrics
}

/** A case that passed under the baseline and fails under the candidate. */
export interface ActivationRegression {
  caseId: string
  baselineSelected: string[]
  candidateSelected: string[]
  falsePositives: string[]
  falseNegatives: string[]
}

export interface ConfigurationComparison {
  baseline: ActivationMetrics
  candidate: ActivationMetrics
  regressions: ActivationRegression[]
  /** True when no case regressed from baseline to candidate. */
  passed: boolean
}

export interface ActivationEvalOptions {
  /**
   * Injected clock for `CapabilityContext`. Defaults to 0 so runs are
   * deterministic; capability selection must not depend on wall-clock time.
   */
  now?: number
}

export class CapabilityEvalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CapabilityEvalError'
  }
}

const CAPABILITY_MODES: readonly CapabilityMode[] = ['personal', 'work']

/** Evaluate one registry against a case set and aggregate the metrics. */
export function evaluateActivation(
  registry: CapabilitySelector,
  cases: readonly ActivationCase[],
  options: ActivationEvalOptions = {},
): ActivationReport {
  const selector = requireSelector(registry)
  const normalized = normalizeCases(cases)
  const now = options.now ?? 0
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new CapabilityEvalError(`now must be a finite number, got ${String(options.now)}`)
  }

  const results = normalized.map((testCase) => {
    const selected = selectedIds(
      selector.select({ mode: testCase.mode, requestText: testCase.requestText, now }),
      testCase.id,
    )
    const expected = new Set(testCase.expectedCapabilityIds)
    const selectedSet = new Set(selected)
    const falsePositives = selected.filter((id) => !expected.has(id))
    const falseNegatives = testCase.expectedCapabilityIds.filter((id) => !selectedSet.has(id))
    return {
      id: testCase.id,
      selected,
      ok: falsePositives.length === 0 && falseNegatives.length === 0,
      falsePositives,
      falseNegatives,
    }
  })

  return { results, metrics: summarize(normalized, results) }
}

/**
 * Compare two configurations of the same capability set over the same cases.
 * `baseline` is the reference run (directive configuration A: empty registry),
 * `candidate` the one under test (configuration E: complete registry).
 */
export function compareConfigurations(
  baseline: CapabilitySelector,
  candidate: CapabilitySelector,
  cases: readonly ActivationCase[],
  options: ActivationEvalOptions = {},
): ConfigurationComparison {
  const baselineReport = evaluateActivation(baseline, cases, options)
  const candidateReport = evaluateActivation(candidate, cases, options)
  const candidateById = new Map(candidateReport.results.map((result) => [result.id, result]))
  const regressions: ActivationRegression[] = []
  for (const result of baselineReport.results) {
    const candidateResult = candidateById.get(result.id)
    if (!result.ok || candidateResult === undefined || candidateResult.ok) continue
    regressions.push({
      caseId: result.id,
      baselineSelected: result.selected,
      candidateSelected: candidateResult.selected,
      falsePositives: candidateResult.falsePositives,
      falseNegatives: candidateResult.falseNegatives,
    })
  }
  return {
    baseline: baselineReport.metrics,
    candidate: candidateReport.metrics,
    regressions,
    passed: regressions.length === 0,
  }
}

function summarize(cases: ActivationCase[], results: ActivationCaseResult[]): ActivationMetrics {
  const total = results.length
  const passed = results.filter((result) => result.ok).length
  const contextCases = cases.filter((testCase) => testCase.expectedCapabilityIds.length > 0)
  const contextHits = contextCases.filter((testCase) => {
    const result = results.find((entry) => entry.id === testCase.id)
    return result !== undefined && ranksExpectedFirst(testCase.expectedCapabilityIds, result.selected)
  }).length
  return {
    cases: total,
    passed,
    activationAccuracy: passed / total,
    incorrectActivationRate: (total - passed) / total,
    contextSelectionAccuracy: contextCases.length === 0 ? 0 : contextHits / contextCases.length,
    contextCases: contextCases.length,
  }
}

/** Every expected id is selected and no unexpected id precedes an expected one. */
function ranksExpectedFirst(expected: string[], selected: string[]): boolean {
  const expectedSet = new Set(expected)
  if (!expected.every((id) => selected.includes(id))) return false
  let lastExpected = -1
  let firstUnexpected = -1
  selected.forEach((id, index) => {
    if (expectedSet.has(id)) lastExpected = index
    else if (firstUnexpected === -1) firstUnexpected = index
  })
  return firstUnexpected === -1 || firstUnexpected > lastExpected
}

function requireSelector(registry: CapabilitySelector): CapabilitySelector {
  if (registry === null || typeof registry !== 'object' || typeof registry.select !== 'function') {
    throw new CapabilityEvalError('a capability selector with a select(context) method is required')
  }
  return registry
}

function normalizeCases(cases: readonly ActivationCase[]): ActivationCase[] {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new CapabilityEvalError('evaluateActivation needs at least one case')
  }
  const seen = new Set<string>()
  return (cases as readonly unknown[]).map((entry, index) => {
    if (!isRecord(entry)) throw new CapabilityEvalError(`case[${index}] must be an object`)
    const id = entry.id
    if (typeof id !== 'string' || id.trim() === '') {
      throw new CapabilityEvalError(`case[${index}] needs a non-empty id`)
    }
    if (seen.has(id)) throw new CapabilityEvalError(`duplicate case id ${id}`)
    seen.add(id)
    const requestText = entry.requestText
    if (typeof requestText !== 'string' || requestText.trim() === '') {
      throw new CapabilityEvalError(`case ${id}: requestText must be a non-empty string`)
    }
    const mode = entry.mode
    if (!CAPABILITY_MODES.includes(mode as CapabilityMode)) {
      throw new CapabilityEvalError(`case ${id}: unknown mode ${String(mode)}; expected one of ${CAPABILITY_MODES.join(', ')}`)
    }
    const expectedCapabilityIds = idList(entry.expectedCapabilityIds, 'expectedCapabilityIds', id)
    const prohibitedCapabilityIds = idList(entry.prohibitedCapabilityIds, 'prohibitedCapabilityIds', id)
    const overlap = expectedCapabilityIds.filter((capabilityId) => prohibitedCapabilityIds.includes(capabilityId))
    if (overlap.length > 0) {
      throw new CapabilityEvalError(`case ${id}: ${overlap.join(', ')} is both expected and prohibited`)
    }
    return { id, requestText, mode: mode as CapabilityMode, expectedCapabilityIds, prohibitedCapabilityIds }
  })
}

function idList(value: unknown, field: string, caseId: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new CapabilityEvalError(`case ${caseId}: ${field} must be an array of ids`)
  const ids: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new CapabilityEvalError(`case ${caseId}: ${field} entries must be non-empty strings`)
    }
    if (ids.includes(entry)) throw new CapabilityEvalError(`case ${caseId}: duplicate id ${entry} in ${field}`)
    ids.push(entry)
  }
  return ids
}

function selectedIds(selected: unknown, caseId: string): string[] {
  if (!Array.isArray(selected)) {
    throw new CapabilityEvalError(`case ${caseId}: select() must return an array of capabilities`)
  }
  const ids: string[] = []
  for (const entry of selected) {
    const id = isRecord(entry) ? entry.id : undefined
    if (typeof id !== 'string' || id.trim() === '') {
      throw new CapabilityEvalError(`case ${caseId}: every selected capability needs a non-empty string id`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
