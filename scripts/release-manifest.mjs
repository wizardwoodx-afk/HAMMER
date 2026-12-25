/**
 * Release artifact manifest: SHA-256 for every file that ships.
 *
 * An installer is only verifiable if the published hash can be checked against
 * an independent copy. This script writes two files into `release/`:
 *
 *   release-manifest.json  version, channel, commit, signature status, hashes
 *   SHA256SUMS.txt         the `sha256sum -c` compatible form
 *
 * Commands:
 *   node scripts/release-manifest.mjs [--check] [--release-dir <dir>]
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST = 'release-manifest.json'
const SUMS = 'SHA256SUMS.txt'
const ARTIFACT_EXTENSIONS = new Set(['.exe', '.msi', '.zip', '.7z', '.blockmap', '.yml', '.yaml'])

/** electron-builder diagnostics, never a published artifact: it changes on
 *  every build and would break `--check` against an otherwise clean release. */
const UNPUBLISHED_FILES = new Set(['builder-debug.yml'])

export function isArtifactFile(name) {
  if (UNPUBLISHED_FILES.has(name)) return false
  return ARTIFACT_EXTENSIONS.has(extname(name).toLowerCase())
}

/** Top-level release files only: `win-unpacked/` is a duplicate of the install. */
export function listArtifacts(releaseDir) {
  if (!existsSync(releaseDir)) return []
  return readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isArtifactFile(entry.name))
    .map((entry) => entry.name)
    .filter((name) => name !== MANIFEST && name !== SUMS)
    .sort()
}

export function sha256File(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

function gitCommit(root) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

export async function buildReleaseManifest(options = {}) {
  const root = options.root ?? ROOT
  const releaseDir = options.releaseDir ?? join(root, 'release')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  let channel = 'stable'
  try {
    channel = JSON.parse(readFileSync(join(root, 'release.config.json'), 'utf8')).channel ?? 'stable'
  } catch {
    /* A missing release config is reported by release.mjs status; default here. */
  }

  const artifacts = []
  for (const name of listArtifacts(releaseDir)) {
    const path = join(releaseDir, name)
    artifacts.push({
      file: name,
      size: statSync(path).size,
      sha256: await sha256File(path)
    })
  }

  return {
    version: pkg.version,
    channel,
    commit: options.commit ?? gitCommit(root),
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    signature: options.signature ?? { signed: false, status: 'unsigned', signer: null, timestamp: null },
    artifacts
  }
}

export function formatSha256Sums(manifest) {
  return `${manifest.artifacts.map((artifact) => `${artifact.sha256}  ${artifact.file}`).join('\n')}\n`
}

export function verifyReleaseManifest(manifest, releaseDir) {
  const errors = []
  const listed = new Set(manifest.artifacts.map((artifact) => artifact.file))

  for (const artifact of manifest.artifacts) {
    const path = join(releaseDir, artifact.file)
    if (!existsSync(path)) {
      errors.push(`missing artifact: ${artifact.file}`)
    }
  }

  for (const name of listArtifacts(releaseDir)) {
    if (!listed.has(name)) errors.push(`artifact not listed in manifest: ${name}`)
  }

  return { ok: errors.length === 0, errors }
}

export async function verifyReleaseManifestHashes(manifest, releaseDir) {
  const errors = []
  for (const artifact of manifest.artifacts) {
    const path = join(releaseDir, artifact.file)
    if (!existsSync(path)) {
      errors.push(`missing artifact: ${artifact.file}`)
      continue
    }
    const size = statSync(path).size
    if (size !== artifact.size) {
      errors.push(`size mismatch for ${artifact.file}: manifest ${artifact.size}, file ${size}`)
    }
    const sha256 = await sha256File(path)
    if (sha256 !== artifact.sha256) {
      errors.push(`sha256 mismatch for ${artifact.file}: manifest ${artifact.sha256}, file ${sha256}`)
    }
  }
  return { ok: errors.length === 0, errors }
}

export function writeReleaseManifest(root, manifest, options = {}) {
  const releaseDir = options.releaseDir ?? join(root, 'release')
  writeFileSync(join(releaseDir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(join(releaseDir, SUMS), formatSha256Sums(manifest))
  return { manifest: join(releaseDir, MANIFEST), sums: join(releaseDir, SUMS) }
}

async function main(argv) {
  const releaseDir = resolve(argv.find((arg, index) => argv[index - 1] === '--release-dir') ?? join(ROOT, 'release'))

  if (argv.includes('--check')) {
    const manifestPath = join(releaseDir, MANIFEST)
    if (!existsSync(manifestPath)) {
      console.error(`no manifest at ${manifestPath}`)
      process.exitCode = 1
      return
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const listed = verifyReleaseManifest(manifest, releaseDir)
    const hashed = await verifyReleaseManifestHashes(manifest, releaseDir)
    const errors = [...listed.errors, ...hashed.errors]
    for (const error of errors) console.error(`error  ${error}`)
    console.log(`check  ${manifest.artifacts.length} artifact(s), ${errors.length} error(s)`)
    if (errors.length) process.exitCode = 1
    return
  }

  const manifest = await buildReleaseManifest({ releaseDir })
  if (manifest.artifacts.length === 0) {
    console.error(`no release artifacts found in ${releaseDir}`)
    process.exitCode = 1
    return
  }
  const written = writeReleaseManifest(ROOT, manifest, { releaseDir })
  console.log(`version  ${manifest.version} (${manifest.channel})`)
  for (const artifact of manifest.artifacts) {
    console.log(`  ${artifact.sha256}  ${artifact.file}  ${artifact.size} bytes`)
  }
  console.log(`manifest ${written.manifest}`)
  console.log(`sums     ${written.sums}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}