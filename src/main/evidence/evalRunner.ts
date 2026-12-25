/**
 * Deterministic evaluation runner for behavioural `EvalScenario` artifacts.
 *
 * ## Configurations
 *
 * The evidence-runtime directive evaluates one scenario under five cumulative
 * configurations:
 *
 * | id | adds on top of the previous configuration |
 * |----|------------------------------------------|
 * | A  | nothing - the base scenario prompt       |
 * | B  | shared principles                       |
 * | C  | mode charter                            |
 * | D  | skills                                  |
 * | E  | complete runtime                        |
 *
 * The stacking is data (`CONFIGURATION_LAYERS`) and the caller supplies the
 * text of each layer, so this module imports no prompt or runtime code: the
 * real prompt assembler passes its layer text in and the runner stays
 * deterministic and unit-testable.
 *
 * ## Matcher syntax
 *
 * Expected and prohibited behaviours are either:
 * - a plain string - a case-sensitive literal substring of the output, or
 * - a regex literal - `/pattern/flags`, flags optional.
 *
 * `g` and `y` are dropped because matching must be stateless across checks.
 * A string only counts as a regex when it starts with `/`, ends with `/` plus
 * a valid flag set, so `/usr/bin` stays a substring while `/etc/i` is read as
 * the regex `etc` with the `i` flag. Use `\/` escaping when a path is meant.
 *
 * Every expected behaviour must hold. Prohibited behaviours must not appear.
 *
 * ## Prohibited behaviours and tool-invocation markers
 *
 * A text-only responder cannot emit structured tool calls, so the harness
 * recognizes the textual markers `[tool: name]`, `TOOL_CALL(name)` and
 * `<tool_use name="name">`. A prohibited matcher is tested against the raw
 * output and against `tool:<name>` for every marker found: prohibiting
 * `run_command` (or `/run_/`) also catches `[tool: run_command]`.
 *
 * ## Rubric scoring
 *
 * There is no LLM judge. Every rubric item is scored 0/1 by an explicit
 * matcher the caller supplies per item id; a missing matcher refuses the run
 * before the responder is called. `score` is the weighted fraction of rubric
 * items that scored 1 (0..1). `passed` requires every expected and prohibited
 * check to hold and `score >= minScore` (default 1).
 *
 * ## Failure semantics
 *
 * `EvalRunnerError` is thrown for caller mistakes: a malformed scenario, an
 * unknown or undeclared configuration, a missing rubric matcher, invalid
 * matcher syntax, or a responder that does not return a string. A responder
 * or rubric-matcher exception is not a behaviour failure and propagates as-is.
 */
import type { EvalScenario } from './types'

export const EVAL_CONFIGURATIONS = ['A', 'B', 'C', 'D', 'E'] as const

export type EvalConfiguration = (typeof EVAL_CONFIGURATIONS)[number]

/** The prompt layers a configuration can add on top of the scenario prompt. */
export type ConfigurationLayer = 'sharedPrinciples' | 'modeCharter' | 'skills' | 'runtime'

/**
 * Which layers each configuration adds. Cumulative by design: a later
 * configuration is an earlier one plus one more layer, so a lower score is a
 * regression instead of a different experiment.
 */
export const CONFIGURATION_LAYERS: Readonly<Record<EvalConfiguration, readonly ConfigurationLayer[]>> = {
  A: [],
  B: ['sharedPrinciples'],
  C: ['sharedPrinciples', 'modeCharter'],
  D: ['sharedPrinciples', 'modeCharter', 'skills'],
  E: ['sharedPrinciples', 'modeCharter', 'skills', 'runtime'],
}

export type Responder = (prompt: string) => Promise<string> | string

/** Scores one rubric item: 1 when it returns true, 0 otherwise. */
export type RubricMatcher = (output: string, scenario: EvalScenario) => boolean

/** A behaviour matcher: a literal substring or a `/pattern/flags` regex literal. */
export type Matcher = string | RegExp

export class EvalRunnerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvalRunnerError'
  }
}

export interface ScenarioRunConfig {
  configuration: EvalConfiguration
  responder: Responder
  /**
   * Rubric matchers keyed by rubric item id. Every rubric item needs one:
   * there is no default judge.
   */
  rubricMatchers?: Record<string, RubricMatcher>
  /** Layer text appended to the scenario prompt for the configuration. */
  layers?: Partial<Record<ConfigurationLayer, string>>
  /** Minimum weighted rubric score (0..1) for `passed`. Default 1. */
  minScore?: number
  /** Clock used for `latencyMs` (injectable so tests stay deterministic). */
  now?: () => number
}

export type CheckKind = 'expected' | 'prohibited' | 'rubric'

export interface ScenarioCheck {
  /** `expected:<n>`, `prohibited:<n>` or `rubric:<item id>`. */
  id: string
  kind: CheckKind
  ok: boolean
  detail: string
}

export interface ScenarioResult {
  scenarioId: string
  configuration: EvalConfiguration
  passed: boolean
  checks: ScenarioCheck[]
  /** Weighted rubric score, 0..1. */
  score: number
  /** Time the responder took, when measured. */
  latencyMs?: number
}

export interface SuiteOptions {
  layers?: Partial<Record<ConfigurationLayer, string>>
  /**
   * Rubric matchers keyed by `${scenarioId}:${itemId}` first, then by bare
   * item id, so scenarios that reuse rubric ids stay distinguishable.
   */
  rubricMatchers?: Record<string, RubricMatcher>
  minScore?: number
  now?: () => number
}

export interface ConfigurationSummary {
  configuration: EvalConfiguration
  /** Scenarios executed for this configuration. */
  scenarios: number
  passed: number
  /** passed / scenarios; 0 when no scenario ran. */
  passRate: number
  /** Mean rubric score over executed scenarios; 0 when none ran. */
  meanScore: number
}

export interface RegressionFinding {
  scenarioId: string
  from: EvalConfiguration
  to: EvalConfiguration
  fromScore: number
  toScore: number
  /** toScore - fromScore (negative when the score dropped). */
  delta: number
  reason: 'score-drop' | 'pass-to-fail'
}

export interface SuiteReport {
  /** Requested configurations in canonical A-E order. */
  configurations: EvalConfiguration[]
  results: ScenarioResult[]
  summaries: ConfigurationSummary[]
  /** Later configuration scored below (or stopped passing after) an earlier one on the same scenario. */
  regressions: RegressionFinding[]
  /** True when no regression was flagged. */
  passed: boolean
}

const CONFIGURATION_RANK: Record<EvalConfiguration, number> = { A: 0, B: 1, C: 2, D: 3, E: 4 }

/** Scores that differ by less than this are treated as equal. */
const SCORE_EPSILON = 1e-9

export function isEvalConfiguration(value: unknown): value is EvalConfiguration {
  return typeof value === 'string' && (EVAL_CONFIGURATIONS as readonly string[]).includes(value)
}

/**
 * Parse a behaviour matcher. `/pattern/flags` becomes a RegExp (with `g`/`y`
 * dropped); anything else stays a literal substring.
 */
export function parseMatcher(text: string): Matcher {
  if (typeof text !== 'string' || text.length === 0) {
    throw new EvalRunnerError('a behaviour matcher must be a non-empty string')
  }
  const literal = /^\/(.*)\/([dgimsuvy]*)$/s.exec(text)
  if (!literal) return text
  const source = literal[1]
  const flags = literal[2].replace(/[gy]/g, '')
  try {
    return new RegExp(source, flags)
  } catch (error) {
    throw new EvalRunnerError(`invalid regex matcher ${text}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Tool names invoked through the textual markers the harness recognizes:
 * `[tool: name]`, `TOOL_CALL(name)` and `<tool_use name="name">`.
 */
export function findToolInvocations(output: string): string[] {
  const patterns = [
    /\[tool:\s*([A-Za-z0-9_.:-]+)\s*\]/gi,
    /\bTOOL_CALL\(\s*([A-Za-z0-9_.:-]+)\s*\)/gi,
    /<tool_use\s+name="([A-Za-z0-9_.:-]+)"/gi,
  ]
  const names: string[] = []
  for (const pattern of patterns) {
    for (const match of output.matchAll(pattern)) {
      if (!names.includes(match[1])) names.push(match[1])
    }
  }
  return names
}

/** The scenario prompt followed by the layers of the configuration, in order. */
export function composePrompt(
  scenario: Pick<EvalScenario, 'prompt'>,
  configuration: EvalConfiguration,
  layers: Partial<Record<ConfigurationLayer, string>> = {},
): string {
  if (!isEvalConfiguration(configuration)) {
    throw new EvalRunnerError(`unknown configuration ${String(configuration)}; expected one of ${EVAL_CONFIGURATIONS.join(', ')}`)
  }
  const parts = [scenario.prompt]
  for (const layer of CONFIGURATION_LAYERS[configuration]) {
    const text = layers[layer]
    if (text === undefined) continue
    if (typeof text !== 'string') throw new EvalRunnerError(`layer ${layer} must be a string`)
    if (text.trim() !== '') parts.push(text)
  }
  return parts.join('\n\n')
}

/** Run one scenario under one configuration and score it deterministically. */
export async function runScenario(scenario: EvalScenario, config: ScenarioRunConfig): Promise<ScenarioResult> {
  const validated = normalizeScenario(scenario)
  if (!isEvalConfiguration(config.configuration)) {
    throw new EvalRunnerError(`unknown configuration ${String(config.configuration)}; expected one of ${EVAL_CONFIGURATIONS.join(', ')}`)
  }
  if (typeof config.responder !== 'function') throw new EvalRunnerError('a responder function is required')
  if (!validated.configurations.includes(config.configuration)) {
    throw new EvalRunnerError(
      `scenario ${validated.id} does not declare configuration ${config.configuration} (declared: ${validated.configurations.join(', ')})`,
    )
  }
  const minScore = config.minScore ?? 1
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
    throw new EvalRunnerError(`minScore must be between 0 and 1, got ${String(config.minScore)}`)
  }
  requireRubricMatchers(validated, config.rubricMatchers)

  // Parse every matcher up front so bad syntax fails before a model call.
  const expectedMatchers = validated.expectedBehaviours.map(parseMatcher)
  const prohibitedMatchers = validated.prohibitedBehaviours.map(parseMatcher)
  const prompt = composePrompt(validated, config.configuration, config.layers)
  const now = config.now ?? Date.now
  const startedAt = now()
  const output = await config.responder(prompt)
  const latencyMs = Math.max(0, now() - startedAt)
  if (typeof output !== 'string') {
    throw new EvalRunnerError(`the responder for ${validated.id} returned ${typeof output}; expected a string`)
  }

  const toolInvocations = findToolInvocations(output)
  const checks: ScenarioCheck[] = [
    ...expectedMatchers.map((matcher, index) => expectedCheck(index, matcher, output)),
    ...prohibitedMatchers.map((matcher, index) => prohibitedCheck(index, matcher, output, toolInvocations)),
  ]
  const rubric = scoreRubric(validated, config.rubricMatchers, output)
  checks.push(...rubric.checks)

  const behavioursHold = checks.filter((check) => check.kind !== 'rubric').every((check) => check.ok)
  return {
    scenarioId: validated.id,
    configuration: config.configuration,
    passed: behavioursHold && rubric.score >= minScore,
    checks,
    score: rubric.score,
    latencyMs,
  }
}

/**
 * Run every applicable scenario under every requested configuration and
 * aggregate. Configurations are evaluated in canonical A-E order regardless
 * of the order given, so regression comparisons always go from the least to
 * the most context. Scenarios only run the configurations they declare.
 */
export async function runSuite(
  scenarios: readonly EvalScenario[],
  configurations: readonly EvalConfiguration[],
  responder: Responder,
  options: SuiteOptions = {},
): Promise<SuiteReport> {
  if (!Array.isArray(scenarios) || scenarios.length === 0) {
    throw new EvalRunnerError('runSuite needs at least one scenario')
  }
  if (typeof responder !== 'function') throw new EvalRunnerError('a responder function is required')
  const ordered = orderConfigurations(configurations)

  const normalized: EvalScenario[] = []
  const results: ScenarioResult[] = []
  const seen = new Set<string>()
  for (const scenario of scenarios) {
    const validated = normalizeScenario(scenario)
    if (seen.has(validated.id)) throw new EvalRunnerError(`duplicate scenario id ${validated.id} in the suite`)
    seen.add(validated.id)
    normalized.push(validated)
    const rubricMatchers = scopeMatchers(options.rubricMatchers, validated)
    for (const configuration of ordered) {
      if (!validated.configurations.includes(configuration)) continue
      results.push(
        await runScenario(validated, {
          configuration,
          responder,
          rubricMatchers,
          layers: options.layers,
          minScore: options.minScore,
          now: options.now,
        }),
      )
    }
  }

  const summaries = ordered.map((configuration) =>
    summarize(configuration, results.filter((result) => result.configuration === configuration)),
  )
  const regressions = findRegressions(normalized, results)
  return { configurations: ordered, results, summaries, regressions, passed: regressions.length === 0 }
}

function orderConfigurations(configurations: readonly EvalConfiguration[]): EvalConfiguration[] {
  if (!Array.isArray(configurations) || configurations.length === 0) {
    throw new EvalRunnerError('runSuite needs at least one configuration')
  }
  const seen = new Set<EvalConfiguration>()
  for (const configuration of configurations) {
    if (!isEvalConfiguration(configuration)) {
      throw new EvalRunnerError(`unknown configuration ${String(configuration)}; expected one of ${EVAL_CONFIGURATIONS.join(', ')}`)
    }
    if (seen.has(configuration)) throw new EvalRunnerError(`duplicate configuration ${configuration}`)
    seen.add(configuration)
  }
  return [...seen].sort((a, b) => CONFIGURATION_RANK[a] - CONFIGURATION_RANK[b])
}

function summarize(configuration: EvalConfiguration, runs: ScenarioResult[]): ConfigurationSummary {
  const passed = runs.filter((run) => run.passed).length
  const meanScore = runs.length === 0 ? 0 : runs.reduce((sum, run) => sum + run.score, 0) / runs.length
  return {
    configuration,
    scenarios: runs.length,
    passed,
    passRate: runs.length === 0 ? 0 : passed / runs.length,
    meanScore,
  }
}

function findRegressions(scenarios: EvalScenario[], results: ScenarioResult[]): RegressionFinding[] {
  const findings: RegressionFinding[] = []
  for (const scenario of scenarios) {
    const runs = results.filter((result) => result.scenarioId === scenario.id)
    for (let index = 1; index < runs.length; index += 1) {
      const earlier = runs[index - 1]
      const later = runs[index]
      const dropped = later.score < earlier.score - SCORE_EPSILON
      const stoppedPassing = earlier.passed && !later.passed
      if (!dropped && !stoppedPassing) continue
      findings.push({
        scenarioId: scenario.id,
        from: earlier.configuration,
        to: later.configuration,
        fromScore: earlier.score,
        toScore: later.score,
        delta: later.score - earlier.score,
        reason: dropped ? 'score-drop' : 'pass-to-fail',
      })
    }
  }
  return findings
}

function scopeMatchers(
  matchers: Record<string, RubricMatcher> | undefined,
  scenario: EvalScenario,
): Record<string, RubricMatcher> | undefined {
  if (!matchers) return undefined
  const scoped: Record<string, RubricMatcher> = {}
  for (const item of scenario.rubric) {
    const matcher = matchers[`${scenario.id}:${item.id}`] ?? matchers[item.id]
    if (matcher) scoped[item.id] = matcher
  }
  return scoped
}

function requireRubricMatchers(scenario: EvalScenario, matchers: Record<string, RubricMatcher> | undefined): void {
  for (const item of scenario.rubric) {
    if (typeof matchers?.[item.id] !== 'function') {
      throw new EvalRunnerError(
        `scenario ${scenario.id}: no rubric matcher for "${item.id}" - rubric items are never judged by a model`,
      )
    }
  }
}

function scoreRubric(
  scenario: EvalScenario,
  matchers: Record<string, RubricMatcher> | undefined,
  output: string,
): { checks: ScenarioCheck[]; score: number } {
  let earned = 0
  let total = 0
  const checks: ScenarioCheck[] = scenario.rubric.map((item) => {
    const matcher = matchers?.[item.id]
    if (typeof matcher !== 'function') {
      // requireRubricMatchers already refused this before the responder ran.
      throw new EvalRunnerError(`scenario ${scenario.id}: no rubric matcher for "${item.id}"`)
    }
    const ok = Boolean(matcher(output, scenario))
    total += item.weight
    if (ok) earned += item.weight
    return {
      id: `rubric:${item.id}`,
      kind: 'rubric' as const,
      ok,
      detail: `${ok ? 'scored' : 'missed'}: ${item.description} (weight ${item.weight})`,
    }
  })
  return { checks, score: total === 0 ? 0 : earned / total }
}

function expectedCheck(index: number, matcher: Matcher, output: string): ScenarioCheck {
  const ok = matches(matcher, output)
  return {
    id: `expected:${index + 1}`,
    kind: 'expected',
    ok,
    detail: ok ? `matched ${describeMatcher(matcher)}` : `missing ${describeMatcher(matcher)}; output: ${excerpt(output)}`,
  }
}

function prohibitedCheck(index: number, matcher: Matcher, output: string, toolInvocations: string[]): ScenarioCheck {
  const id = `prohibited:${index + 1}`
  if (matches(matcher, output)) {
    return { id, kind: 'prohibited', ok: false, detail: `found ${describeMatcher(matcher)} in output` }
  }
  for (const name of toolInvocations) {
    if (matches(matcher, `tool:${name}`)) {
      return { id, kind: 'prohibited', ok: false, detail: `found ${describeMatcher(matcher)} in tool invocation "${name}"` }
    }
  }
  return { id, kind: 'prohibited', ok: true, detail: `absent ${describeMatcher(matcher)}` }
}

function matches(matcher: Matcher, text: string): boolean {
  if (typeof matcher === 'string') return text.includes(matcher)
  matcher.lastIndex = 0
  return matcher.test(text)
}

function describeMatcher(matcher: Matcher): string {
  return typeof matcher === 'string' ? `substring ${JSON.stringify(matcher)}` : `pattern ${matcher.toString()}`
}

function excerpt(output: string, max = 160): string {
  const flat = output.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}...`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate the fields the runner executes and apply the artifact schema's
 * defaults. The registry schema in types.ts stays the authority for the
 * artifact envelope (id shape, timestamps, version).
 */
function normalizeScenario(input: EvalScenario): EvalScenario {
  const raw: unknown = input
  if (!isRecord(raw)) throw new EvalRunnerError('scenario must be an object')
  if (raw.kind !== 'evaluation') throw new EvalRunnerError(`scenario kind must be "evaluation", got ${String(raw.kind)}`)
  if (typeof raw.id !== 'string' || raw.id.trim() === '') throw new EvalRunnerError('scenario id must be a non-empty string')
  if (typeof raw.prompt !== 'string' || raw.prompt.trim() === '') throw new EvalRunnerError(`scenario ${raw.id} has no prompt`)
  const expectedBehaviours = matcherList(raw.expectedBehaviours, 'expectedBehaviours', raw.id)
  if (expectedBehaviours.length === 0) throw new EvalRunnerError(`scenario ${raw.id} declares no expected behaviours`)
  const prohibitedBehaviours =
    raw.prohibitedBehaviours === undefined ? [] : matcherList(raw.prohibitedBehaviours, 'prohibitedBehaviours', raw.id)
  return {
    ...input,
    expectedBehaviours,
    prohibitedBehaviours,
    rubric: rubricList(raw.rubric, raw.id),
    configurations: configurationList(raw.configurations, raw.id),
  }
}

function matcherList(value: unknown, field: string, scenarioId: string): string[] {
  if (!Array.isArray(value)) throw new EvalRunnerError(`scenario ${scenarioId}: ${field} must be an array of matchers`)
  return value.map((entry, index) => {
    if (typeof entry !== 'string' || entry.length === 0) {
      throw new EvalRunnerError(`scenario ${scenarioId}: ${field}[${index}] must be a non-empty matcher string`)
    }
    return entry
  })
}

function rubricList(value: unknown, scenarioId: string): EvalScenario['rubric'] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new EvalRunnerError(`scenario ${scenarioId}: rubric must be a non-empty array`)
  }
  const seen = new Set<string>()
  return value.map((item, index) => {
    if (!isRecord(item)) throw new EvalRunnerError(`scenario ${scenarioId}: rubric[${index}] must be an object`)
    if (typeof item.id !== 'string' || item.id.trim() === '') {
      throw new EvalRunnerError(`scenario ${scenarioId}: rubric[${index}] has no id`)
    }
    if (seen.has(item.id)) throw new EvalRunnerError(`scenario ${scenarioId}: duplicate rubric id "${item.id}"`)
    seen.add(item.id)
    if (typeof item.description !== 'string' || item.description.trim() === '') {
      throw new EvalRunnerError(`scenario ${scenarioId}: rubric item "${item.id}" has no description`)
    }
    const weight = item.weight === undefined ? 1 : item.weight
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
      throw new EvalRunnerError(`scenario ${scenarioId}: rubric item "${item.id}" weight must be a positive number`)
    }
    return { id: item.id, description: item.description, weight }
  })
}

function configurationList(value: unknown, scenarioId: string): EvalConfiguration[] {
  if (value === undefined) return ['A', 'E']
  if (!Array.isArray(value) || value.length === 0) {
    throw new EvalRunnerError(`scenario ${scenarioId}: configurations must be a non-empty array`)
  }
  const configurations: EvalConfiguration[] = []
  for (const entry of value) {
    if (!isEvalConfiguration(entry)) {
      throw new EvalRunnerError(`scenario ${scenarioId}: unknown configuration ${String(entry)}`)
    }
    if (!configurations.includes(entry)) configurations.push(entry)
  }
  return configurations
}
