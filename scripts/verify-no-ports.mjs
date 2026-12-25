import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const mainDir = join(root, 'src', 'main')

const ALLOWED = new Set([
  'src/main/auth/betterAuth.ts',
  'src/main/backend/api/server.ts',
  'src/main/backend/gateway/index.ts',
  'src/main/engine/bridge.ts',
  'src/main/engine/supervisor.ts',
  'src/main/fleet/server.ts',
  'src/main/selfimpulse/engine/cowork-engine.ts',
  'src/main/services/table.ts',
  'src/main/services/channels.ts'
])

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.ts$/.test(entry.name) && !/\.(test|spec)\.ts$/.test(entry.name)) out.push(full)
  }
  return out
}

const violations = []
for (const file of walk(mainDir)) {
  const rel = relative(root, file).replace(/\\/g, '/')
  if (ALLOWED.has(rel)) continue
  const content = readFileSync(file, 'utf8')
  const lines = content.split(/\r?\n/)
  lines.forEach((line, idx) => {
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
    if (/\.listen\s*\(/.test(line)) {
      violations.push(`${rel}:${idx + 1}: ${trimmed}`)
    }
  })
}

if (violations.length > 0) {
  console.error('Unexpected listener calls in main-process code:\n' + violations.join('\n'))
  process.exit(1)
}
console.log(`verify:no-ports OK (${ALLOWED.size} allowlisted files checked)`)
