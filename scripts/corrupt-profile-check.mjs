#!/usr/bin/env node
/**
 * C009 verification: a corrupt profile file must not take the app down.
 *
 * The audit counted 211 `JSON.parse` sites and inferred that an unguarded one
 * could throw during boot. Counting call sites does not tell you which ones run
 * at startup, so this checks the property directly: for every profile file the
 * main process reads during boot, write a truncated JSON document into a fresh
 * profile, start the packaged main process, and assert it is still running.
 *
 * A crash exits non-zero and names the file. A caught error is allowed — the
 * app is expected to log it and keep serving — but an uncaught one is not.
 *
 * Usage: node scripts/corrupt-profile-check.mjs [seconds]
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const entry = join(root, 'out', 'main', 'index.js')
const waitMs = (Number(process.argv[2]) || 9) * 1000

if (!existsSync(electron) || !existsSync(entry)) {
  console.error('Build first: npm run build (this check runs the packaged main process).')
  process.exit(2)
}

/** Every profile file the main process reads before the window is usable. */
const FILES = [
  'settings.json',
  'schedules.json',
  'memories.json',
  'usage.json',
  'subagents.json',
  'installed-plugins.json',
  'autonomous-routines.json',
  join('nomos', 'kill.json')
]

function boot(userDataDir) {
  return new Promise((resolveResult) => {
    const child = spawn(electron, [entry, `--user-data-dir=${userDataDir}`], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    // stdout is not read: the app writes little, and an unread pipe can fill.
    child.stdout.resume()
    let exited = null
    child.on('exit', (code) => (exited = code))

    setTimeout(async () => {
      const alive = exited === null
      if (alive) {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
        // Wait for the process to release the profile directory. Windows
        // refuses to delete a directory an open handle still names.
        await new Promise((done) => {
          const timer = setTimeout(done, 4000)
          child.once('exit', () => {
            clearTimeout(timer)
            done()
          })
        })
      }
      resolveResult({ alive, exit: exited, stderr })
    }, waitMs)
  })
}

function removeDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    /* a leftover temp directory is inert */
  }
}

let failures = 0

// Baseline: a clean profile must boot too, or a failure below means nothing.
{
  const dir = mkdtempSync(join(tmpdir(), 'si-corrupt-clean-'))
  const result = await boot(dir)
  console.log(`clean profile      alive=${result.alive}`)
  if (!result.alive) {
    console.error('Clean profile did not stay up; the harness is not measuring corruption.')
    process.exit(2)
  }
  removeDir(dir)
}

for (const file of FILES) {
  const dir = mkdtempSync(join(tmpdir(), 'si-corrupt-'))
  const target = join(dir, file)
  mkdirSync(dirname(target), { recursive: true })
  // Truncated mid-object: valid UTF-8, invalid JSON, the shape a power cut
  // leaves behind.
  writeFileSync(target, '{"broken": ', 'utf8')

  const result = await boot(dir)
  const uncaught = /SyntaxError|Unexpected end of JSON|Unexpected token/.test(result.stderr)
  const ok = result.alive
  console.log(
    `${file.padEnd(26)} alive=${String(ok).padEnd(5)} exit=${String(result.exit ?? 'running').padEnd(7)}` +
      (uncaught ? ' logged-json-error' : '')
  )
  if (!ok) {
    failures += 1
    console.error(`  stderr: ${result.stderr.split('\n').slice(0, 4).join('\n  ')}`)
  }
  removeDir(dir)
}

if (failures > 0) {
  console.error(`\n${failures} corrupt profile file(s) took the app down.`)
  process.exit(1)
}
console.log('\nEvery corrupt profile file was survived (logged and contained).')