/**
 * Integrity manifest for the bundled Craft app CLIs.
 *
 * `resources/craft-apps/` ships third-party executables and their license
 * files as build inputs. Without a manifest, a replaced or corrupted binary
 * ships silently. `SHA256SUMS.txt` (same directory) pins every file's
 * SHA-256; this script verifies the tree against it, and the build runs it
 * first.
 *
 *   node scripts/verify-craft-apps.mjs           verify (exit 1 on drift)
 *   node scripts/verify-craft-apps.mjs --write   regenerate SHA256SUMS.txt
 *
 * Policy:
 * - Text files (NOTICE, OFL-*.txt, *.md, including SHA256SUMS.txt) are
 *   hashed after normalizing CRLF to LF, so a Windows checkout with
 *   core.autocrlf=true matches the same manifest as an LF checkout.
 * - Large CLI binaries marked OPTIONAL_BINARIES are not committed to the
 *   public snapshot (see resources/craft-apps/README.md). When absent, they
 *   produce a warning summary instead of a failure. When present, their
 *   hashes are verified exactly like every other file; a corrupted or
 *   unexpected file is always a failure.
 *
 * Regenerate ONLY after intentionally replacing a binary with the
 * matching official release (see resources/craft-apps/README.md), and
 * review the diff — a one-line hash change is a binary change.
 *
 * The README and the manifest itself are excluded: docs should be
 * editable without invalidating the binary pins.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dir = join(root, 'resources', 'craft-apps')
const manifestPath = join(dir, 'SHA256SUMS.txt')
const WRITE = process.argv.includes('--write')

/**
 * Large CLI executables intentionally omitted from the public repository
 * snapshot because they exceed GitHub's practical binary size. The rest of
 * each app (NOTICE/OFL text, assets) still ships. If one is supplied
 * locally, it is verified against the pinned hash like any other file.
 */
const OPTIONAL_BINARIES = new Set([
  'cadcraft/cadcraft-cli.exe',
  'deckcraft/deckcraft-cli.exe',
  'designcraft/designcraft-cli.exe',
  'effectcraft/effectcraft-cli.exe',
  'figcraft/figcraft-cli.exe',
  'filmcraft/filmcraft-cli.exe',
  'lightcraft/lightcraft-cli.exe',
  'pdfcraft/pdfcraft-cli.exe',
  'photocraft/photocraft-cli.exe',
  'vectorcraft/vectorcraft-cli.exe',
  'wordcraft/wordcraft-cli.exe'
])

function isText(rel) {
  const name = basename(rel)
  return name === 'NOTICE' || /\.(txt|md)$/i.test(name)
}

function walk(current, out = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function toPosix(p) {
  return p.split(sep).join('/')
}

function normalizeLf(buf) {
  const out = Buffer.allocUnsafe(buf.length)
  let j = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) continue
    out[j++] = buf[i]
  }
  return out.subarray(0, j)
}

async function sha256(file, rel) {
  if (isText(rel)) {
    return createHash('sha256').update(normalizeLf(readFileSync(file))).digest('hex')
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function collect() {
  const files = walk(dir)
    .map((f) => toPosix(relative(dir, f)))
    .filter((rel) => rel !== 'SHA256SUMS.txt' && rel !== 'README.md')
    .sort()
  const entries = []
  for (const rel of files) {
    entries.push(`${await sha256(join(dir, rel), rel)}  ${rel}`)
  }
  return entries
}

function parseManifest(text) {
  return new Map(
    text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => [l.slice(66), l.slice(0, 64)])
  )
}

const actual = await collect()
const actualMap = new Map(actual.map((l) => [l.slice(66), l.slice(0, 64)]))
const previousMap = existsSync(manifestPath) ? parseManifest(readFileSync(manifestPath, 'utf8')) : new Map()

if (WRITE) {
  // Preserve pinned hashes for optional binaries that are absent locally so
  // regenerating on a fresh clone does not silently drop their pins.
  const entries = [...actualMap]
  for (const rel of OPTIONAL_BINARIES) {
    if (!actualMap.has(rel) && previousMap.has(rel)) {
      entries.push([rel, previousMap.get(rel)])
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  writeFileSync(
    manifestPath,
    entries.map(([rel, hash]) => `${hash}  ${rel}`).join('\n') + '\n',
    'utf8'
  )
  console.log(`[craft-apps] wrote ${entries.length} entries to SHA256SUMS.txt`)
  process.exit(0)
}

if (!existsSync(manifestPath)) {
  console.error(
    '[craft-apps] SHA256SUMS.txt is missing. Generate it with: node scripts/verify-craft-apps.mjs --write'
  )
  process.exit(1)
}

const expectedMap = parseManifest(readFileSync(manifestPath, 'utf8'))
const problems = []
const omitted = []

for (const [rel, hash] of expectedMap) {
  if (!actualMap.has(rel)) {
    if (OPTIONAL_BINARIES.has(rel)) omitted.push(rel)
    else problems.push(`missing file: ${rel}`)
  } else if (actualMap.get(rel) !== hash) {
    problems.push(`hash mismatch: ${rel}`)
  }
}
for (const rel of actualMap.keys()) {
  if (!expectedMap.has(rel)) problems.push(`unlisted file: ${rel}`)
}

if (problems.length > 0) {
  console.error('[craft-apps] integrity check FAILED:')
  for (const p of problems.slice(0, 25)) console.error(`  - ${p}`)
  if (problems.length > 25) console.error(`  …and ${problems.length - 25} more`)
  console.error(
    'If you intentionally replaced a binary with its official release, regenerate with: node scripts/verify-craft-apps.mjs --write'
  )
  process.exit(1)
}

if (omitted.length > 0) {
  console.warn(
    `[craft-apps] note: ${omitted.length} optional CLI ${omitted.length === 1 ? 'binary is' : 'binaries are'} absent from this checkout (omitted from the public snapshot; see resources/craft-apps/README.md):`
  )
  for (const rel of omitted) console.warn(`  - ${rel}`)
}

console.log(
  `[craft-apps] integrity OK (${actualMap.size} files verified against SHA256SUMS.txt${
    omitted.length > 0 ? `; ${omitted.length} optional binaries omitted` : ''
  })`
)
