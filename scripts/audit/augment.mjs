// scripts/audit/augment.mjs
//
// SARIF / weAudit augmentation pipeline for the scoped main TypeScript tree
// (audit finding F-13). Streams `trailmark augment --json` to a file instead of
// flooding stdout — the full graph is ~200 MB.
//
// Usage:
//   node scripts/audit/augment.mjs                       # baseline graph
//   node scripts/audit/augment.mjs --sarif semgrep.sarif # augment with SARIF
//   node scripts/audit/augment.mjs --weaudit findings.json --out <path>
//   npm run audit:augment -- --sarif semgrep.sarif

import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const argv = process.argv.slice(2)
const outIdx = argv.indexOf('--out')
// Default to a temp file: the full graph is ~112 MB and should not pollute the
// repo. Invoke the node script directly with `--out <path>` to choose a path
// (npm may swallow `--out` when using `npm run ... --`).
const out = outIdx >= 0 && argv[outIdx + 1] ? resolve(argv[outIdx + 1]) : join(tmpdir(), 'selfimpulse-augmented-graph.json')
const toolArgs = argv.filter((_, i) => i !== outIdx && i !== outIdx + 1)

mkdirSync(dirname(out), { recursive: true })
const child = spawn(
  'uv',
  ['run', 'trailmark', 'augment', 'src/main', '--language', 'typescript', '--json', ...toolArgs],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] }
)
const file = createWriteStream(out)
child.stdout.pipe(file)
child.on('error', (err) => {
  console.error(`augment: failed to launch trailmark: ${err.message}`)
  process.exitCode = 1
})
child.on('exit', (code) => {
  file.end(() => {
    console.log(`augment: wrote ${out} (${statSync(out).size} bytes, trailmark exit ${code})`)
    if (code) process.exitCode = code
  })
})
