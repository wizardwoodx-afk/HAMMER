#!/usr/bin/env node
/**
 * Evidence evaluation harness CLI - SKELETON.
 *
 * Loads an evaluations registry (the artifact document written by
 * `ArtifactRegistry<EvalScenario>`: `{ "version": 1, "items": [...] }`),
 * runs configurations A-E through the deterministic eval runner with a stub
 * responder that echoes the composed prompt, and prints a table.
 *
 * THIS SCRIPT DOES NOT CALL A MODEL. The echo responder can only produce text
 * the prompt already contains, and each rubric item is scored by a trivial
 * deterministic matcher (does the echoed output contain the item's
 * description), so most rubric scores will be 0. The point is to prove a
 * registry loads and the A-E pipeline runs end to end; wire a real responder
 * into `runSuite` (src/main/evidence/evalRunner.ts) for actual evaluation.
 *
 * Configurations are cumulative (A base, B + shared principles, C + mode
 * charter, D + skills, E + complete runtime) and each scenario only runs the
 * configurations it declares. No layer text is supplied here, so every
 * configuration currently sees the same base prompt.
 *
 * Exit codes: 0 clean run, 1 regressions flagged, 2 bad input.
 *
 * Usage: node scripts/evidence-eval.mjs <path-to-evaluations-registry.json>
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const USAGE = 'Usage: node scripts/evidence-eval.mjs <path-to-evaluations-registry.json>'

const registryPath = process.argv[2]
if (!registryPath) {
  console.error(USAGE)
  process.exit(2)
}

let document
try {
  const raw = await readFile(resolve(registryPath), 'utf8')
  // Windows editors (and PowerShell's Set-Content -Encoding utf8) may prepend a BOM.
  document = JSON.parse(raw.replace(/^\uFEFF/, ''))
} catch (error) {
  console.error(`Could not read evaluations registry ${registryPath}: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

if (!document || document.version !== 1 || !Array.isArray(document.items)) {
  console.error('Not an artifact registry document: expected { "version": 1, "items": [...] }')
  process.exit(2)
}

const evaluations = document.items.filter((item) => item && item.kind === 'evaluation')

// Node 24 strips the runner's types at import time; it only imports types at
// runtime, so the .ts module loads with no build step.
const { runSuite, EVAL_CONFIGURATIONS, CONFIGURATION_LAYERS } = await import('../src/main/evidence/evalRunner.ts')

console.log('Evidence evaluation harness - SKELETON (stub responder; NO model is called)')
console.log(`registry: ${resolve(registryPath)} (${evaluations.length} evaluation artifacts)`)
console.log(
  `configurations: ${EVAL_CONFIGURATIONS.map((configuration) => `${configuration}=${configurationLabel(configuration)}`).join('  ')}`,
)
console.log('')

if (evaluations.length === 0) {
  console.log('No evaluation artifacts in this registry; nothing to run.')
  process.exit(0)
}

// The echo responder: returns the composed prompt unchanged and never calls a model.
const echo = (prompt) => prompt

// Deterministic placeholder matchers: a rubric item scores 1 only when the
// echoed output already contains its description (usually it will not).
const rubricMatchers = {}
for (const item of evaluations) {
  for (const entry of item.rubric ?? []) {
    if (!entry || typeof entry.id !== 'string') continue
    rubricMatchers[`${item.id}:${entry.id}`] = (output) => output.includes(entry.description)
  }
}

let report
try {
  report = await runSuite(evaluations, EVAL_CONFIGURATIONS, echo, { rubricMatchers })
} catch (error) {
  console.error(`Evaluation run refused: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

printTable(
  ['scenario', 'config', 'passed', 'score', 'checks'],
  report.results.map((result) => [
    result.scenarioId,
    result.configuration,
    result.passed ? 'yes' : 'no',
    result.score.toFixed(2),
    `${result.checks.filter((check) => check.ok).length}/${result.checks.length}`,
  ]),
)

console.log('')
printTable(
  ['config', 'scenarios', 'passed', 'pass rate', 'mean score'],
  report.summaries.map((summary) => [
    summary.configuration,
    summary.scenarios,
    summary.passed,
    `${Math.round(summary.passRate * 100)}%`,
    summary.meanScore.toFixed(2),
  ]),
)

console.log('')
if (report.regressions.length === 0) {
  console.log('regressions: none')
} else {
  console.log(`regressions: ${report.regressions.length}`)
  for (const regression of report.regressions) {
    console.log(
      `  ${regression.scenarioId}: ${regression.from} -> ${regression.to} score ${regression.fromScore.toFixed(2)} -> ${regression.toScore.toFixed(2)} (${regression.reason})`,
    )
  }
}
console.log('SKELETON: stub responder only - no model was called.')

process.exitCode = report.regressions.length > 0 ? 1 : 0

function configurationLabel(configuration) {
  const layers = CONFIGURATION_LAYERS[configuration]
  return layers.length === 0 ? 'base' : `base+${layers.join('+')}`
}

function printTable(headers, rows) {
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => String(row[column] ?? '').length)),
  )
  const format = (cells) => cells.map((cell, column) => String(cell ?? '').padEnd(widths[column])).join('  ')
  console.log(format(headers))
  console.log(widths.map((width) => '-'.repeat(width)).join('  '))
  for (const row of rows) console.log(format(row))
}
