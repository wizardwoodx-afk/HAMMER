/**
 * P4 runtime evidence runner for the packaged Windows app.
 *
 * Usage:
 *   node scripts/p4-runtime/run.mjs [--exe <path>] [--out <dir>] [--only id,id]
 *
 * Scenarios are independent: each launches its own packaged process against a
 * fresh profile unless the scenario is explicitly about persistence. Evidence
 * is written as one JSON file per scenario plus summary.json.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ROOT } from './harness.mjs'
import { corruptProfile, freshLaunch, restartPersistence } from './scenarios-shell.mjs'
import { keyboardFocus, reducedMotion } from './scenarios-ui.mjs'
import { viewportsZoom } from './scenarios-zoom.mjs'
import {
  apiTimeout,
  concurrency,
  crashRecovery,
  longSession,
  offline,
  providerFailure,
  streamingCancel
} from './scenarios-agent.mjs'

const argValue = (flag) => {
  const index = process.argv.indexOf(flag)
  return index === -1 ? undefined : process.argv[index + 1]
}

const EXE = resolve(argValue('--exe') ?? join(ROOT, 'release', 'win-unpacked', 'SelfImpulse.exe'))
const OUT = resolve(
  argValue('--out') ?? join('D:', 'selfimpulse', 'audit', 'p4', new Date().toISOString().replace(/[:.]/g, '-'))
)
const ONLY = argValue('--only')?.split(',').filter(Boolean) ?? null

if (!existsSync(EXE)) {
  console.error(`packaged app not found: ${EXE}\nBuild it with: npm run pack`)
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })

const ALL = [
  ['fresh-launch', freshLaunch],
  ['restart-persistence', restartPersistence],
  ['corrupt-profile', corruptProfile],
  ['keyboard-focus', keyboardFocus],
  ['reduced-motion', reducedMotion],
  ['viewports-zoom', viewportsZoom],
  ['concurrency', concurrency],
  ['streaming-cancel', streamingCancel],
  ['provider-failure', providerFailure],
  ['api-timeout', apiTimeout],
  ['offline', offline],
  ['long-session', longSession],
  ['crash-recovery', crashRecovery]
]

const selected = ONLY ? ALL.filter(([id]) => ONLY.includes(id)) : ALL
if (selected.length === 0) {
  console.error(`no scenario matched --only ${ONLY.join(',')}`)
  process.exit(2)
}

const results = []
console.log(`packaged app  ${EXE}`)
console.log(`evidence      ${OUT}`)
console.log(`scenarios     ${selected.map(([id]) => id).join(', ')}\n`)

for (const [id, scenario] of selected) {
  const started = Date.now()
  try {
    const result = await scenario({ exe: EXE, out: OUT })
    result.durationMs = Date.now() - started
    results.push(result)
    writeFileSync(join(OUT, `${id}.json`), `${JSON.stringify(result, null, 2)}\n`)
    const mark = result.status === 'pass' ? 'PASS' : result.status === 'warn' ? 'WARN' : 'FAIL'
    console.log(`[${mark}] ${id} — ${result.title} (${result.durationMs} ms)`)
    for (const check of result.checks) {
      console.log(`       ${check.ok === true ? 'ok ' : check.ok === false ? 'FAIL' : 'note'}  ${check.name}: ${check.detail}`)
    }
  } catch (error) {
    const result = {
      id,
      title: id,
      status: 'fail',
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      checks: [{ name: 'scenario completed', ok: false, detail: String(error?.stack ?? error) }],
      measurements: null
    }
    results.push(result)
    writeFileSync(join(OUT, `${id}.json`), `${JSON.stringify(result, null, 2)}\n`)
    console.log(`[FAIL] ${id} — threw: ${String(error?.message ?? error)}`)
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  exe: EXE,
  evidenceDir: OUT,
  scenarios: results.map((result) => ({
    id: result.id,
    title: result.title,
    status: result.status,
    durationMs: result.durationMs,
    checks: result.checks.length,
    failed: result.checks.filter((check) => check.ok === false).length
  })),
  totals: {
    pass: results.filter((result) => result.status === 'pass').length,
    warn: results.filter((result) => result.status === 'warn').length,
    fail: results.filter((result) => result.status === 'fail').length
  }
}
writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)

console.log(
  `\n${summary.totals.pass} pass, ${summary.totals.warn} warn, ${summary.totals.fail} fail — ${OUT}`
)
process.exitCode = summary.totals.fail > 0 ? 1 : 0