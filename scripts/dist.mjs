/**
 * Builds the distributable and records its integrity.
 *
 * Code signing needs the certificate password, which is deliberately not stored
 * in the repository. When the password is present the installer is signed and
 * then verified against the publisher in `release.config.json`; when it is
 * absent the build still runs, unsigned, so a package can always be produced.
 * A release build can refuse that with `--require-signed` (or
 * `RELEASE_REQUIRE_SIGNED=1`).
 *
 * After electron-builder writes its artifacts, this script writes
 * `release/release-manifest.json` and `release/SHA256SUMS.txt`. The manifest
 * records the signature verdict, so a published hash and a published signature
 * are checked from the same run.
 */
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildReleaseManifest,
  writeReleaseManifest,
  verifyReleaseManifestHashes
} from './release-manifest.mjs'
import { evaluateSignature, readSignature } from './verify-signature.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(root, 'node_modules', 'electron-builder', 'cli.js')

const password = process.env.CSC_KEY_PASSWORD || process.env.WIN_CSC_KEY_PASSWORD
const args = process.argv.slice(2)
const requireSigned = args.includes('--require-signed') || process.env.RELEASE_REQUIRE_SIGNED === '1'
const builderArgs = args.filter((arg) => arg !== '--require-signed' && arg !== '--no-manifest')
const flags = []
const env = { ...process.env }

function releaseConfig() {
  try {
    return JSON.parse(readFileSync(join(root, 'release.config.json'), 'utf8'))
  } catch {
    return {}
  }
}

const certificate = process.env.CSC_LINK ||
  process.env.WIN_CSC_LINK ||
  releaseConfig().signing?.certificateFile ||
  'resources/selfimpulse.pfx'

if (password) {
  if (!existsSync(resolve(root, certificate))) {
    console.error(
      `• certificate password is set but the certificate is missing: ${certificate}\n` +
        '  point CSC_LINK at the PFX (or place it there). Refusing to build a ' +
        'release that cannot be signed.'
    )
    process.exit(1)
  }
  flags.push(`-c.win.cscLink=${certificate}`)
} else {
  flags.push('-c.win.signExecutable=false')
  delete env.CSC_LINK
  delete env.WIN_CSC_LINK
  console.log(
    '• no certificate password in the environment, building unsigned\n' +
      '  set CSC_KEY_PASSWORD to sign the installer'
  )
  if (requireSigned) {
    console.error('• --require-signed was given but no certificate password is available')
    process.exit(1)
  }
}

const result = spawnSync(process.execPath, [cli, ...builderArgs, ...flags], {
  cwd: root,
  stdio: 'inherit',
  env
})
if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
if (result.status !== 0) process.exit(result.status ?? 1)

if (args.includes('--dir')) {
  // A directory package has no installer to hash. It is a development
  // artifact, not a release artifact, so there is nothing to sign or publish.
  console.log('• directory package: no installer to sign or manifest')
  process.exit(0)
}

if (args.includes('--no-manifest')) process.exit(0)

const releaseDir = join(root, 'release')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const installer = `${pkg.productName ?? 'SelfImpulse'}-Setup-${pkg.version}.exe`
const installerPath = join(releaseDir, installer)

if (!existsSync(installerPath)) {
  console.error(`• build finished but the expected installer is missing: ${installer}`)
  process.exit(1)
}

let signature = { signed: false, status: 'unsigned', signer: null, timestamp: null }
try {
  const read = readSignature(installerPath)
  const verdict = evaluateSignature(read, {
    requireSigned: Boolean(password) || requireSigned,
    publisher: releaseConfig().signing?.publisherName ?? null
  })
  signature = {
    signed: verdict.signed,
    status: read.status,
    signer: read.signer,
    thumbprint: read.thumbprint,
    timestamp: read.timestampSigner,
    errors: verdict.errors
  }
  if (!verdict.ok) {
    for (const error of verdict.errors) console.error(`• signature: ${error}`)
    process.exit(1)
  }
  console.log(`• signature ${verdict.signed ? 'verified' : 'not present'} (${read.status})`)
} catch (error) {
  if (password || requireSigned) {
    console.error(`• could not verify the signature: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
  console.log(`• signature check skipped: ${error instanceof Error ? error.message : String(error)}`)
}

const manifest = await buildReleaseManifest({ root, releaseDir, signature })
const written = writeReleaseManifest(root, manifest)
const check = await verifyReleaseManifestHashes(manifest, releaseDir)
if (!check.ok) {
  for (const error of check.errors) console.error(`• manifest: ${error}`)
  process.exit(1)
}

const total = manifest.artifacts.reduce((sum, artifact) => sum + artifact.size, 0)
console.log(
  `• manifest ${manifest.artifacts.length} artifact(s), ${(total / 1024 / 1024).toFixed(1)} MB\n` +
    `  ${written.manifest}\n  ${written.sums}`
)