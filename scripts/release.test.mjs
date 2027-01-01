/**
 * The release tooling's mechanical contracts: version consistency, changelog
 * extraction, channel policy, and the artifact manifest.
 *
 * These are pure-function tests over temporary roots. The real installer is
 * never built here; the manifest is exercised against files with the same
 * shape, and tampering is simulated by changing one byte.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  bumpVersion,
  changelogSection,
  changelogVersions,
  compareVersions,
  highestReleasedVersion,
  isValidVersion,
  readReleaseConfig,
  releaseNotesSection,
  releaseStatus,
  validateReleaseConfig,
  versionConsistency
} from './release.mjs'
import {
  buildReleaseManifest,
  formatSha256Sums,
  isArtifactFile,
  listArtifacts,
  verifyReleaseManifest,
  verifyReleaseManifestHashes
} from './release-manifest.mjs'
import { evaluateSignature } from './verify-signature.mjs'

const roots = []

function tempRoot(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'si-release-'))
  roots.push(root)
  for (const [relative, contents] of Object.entries(files)) {
    const path = join(root, relative)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, contents)
  }
  return root
}

function releaseRoot(version = '0.3.0', changelog = '# Changelog\n\n## [Unreleased]\n\n- next\n') {
  return tempRoot({
    'package.json': JSON.stringify({ name: 'selfimpulse', productName: 'SelfImpulse', version }, null, 2),
    'package-lock.json': JSON.stringify({ name: 'selfimpulse', version, packages: { '': { version } } }, null, 2),
    'src/shared/constants.ts': `export const APP_VERSION = '${version}'\n`,
    'CHANGELOG.md': changelog,
    'release.config.json': JSON.stringify({ channel: 'stable', minSupportedVersion: '0.3.0' }, null, 2)
  })
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

describe('version consistency (P3)', () => {
  it('accepts a version format and rejects everything else', () => {
    for (const version of ['0.3.0', '1.2.3', '0.0.1', '1.0.0-beta.2']) {
      expect(isValidVersion(version), version).toBe(true)
    }
    for (const version of ['0.3', 'v1.0.0', '01.2.3', '1.2.3.4', '', null]) {
      expect(isValidVersion(version), String(version)).toBe(false)
    }
  })

  it('compares stable versions numerically, not lexically', () => {
    expect(compareVersions('0.3.0', '0.10.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
  })

  it('finds version drift across all three sources', () => {
    const root = releaseRoot('0.3.0')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'x', version: '0.3.1' }, null, 2))
    const result = versionConsistency(root)
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/drift/)
  })

  it('reports a clean repository as consistent', () => {
    const root = releaseRoot('0.3.0')
    const result = versionConsistency(root)
    expect(result.ok).toBe(true)
    expect(result.version).toBe('0.3.0')
  })
})

describe('changelog extraction (P3)', () => {
  const changelog = `# Changelog

## [Unreleased]

- next thing

## [0.3.0] — 2026-11-12

### Fixed

- first thing

## [0.2.0] — 2026-10-01

- old
`

  it('extracts one version section without the heading', () => {
    const section = changelogSection(changelog, '0.3.0')
    expect(section).toContain('### Fixed')
    expect(section).toContain('- first thing')
    expect(section).not.toContain('old')
    expect(section).not.toContain('## [0.3.0]')
  })

  it('extracts Unreleased', () => {
    expect(changelogSection(changelog, 'Unreleased')).toContain('- next thing')
  })

  it('returns null when the version is absent', () => {
    expect(changelogSection(changelog, '9.9.9')).toBeNull()
  })

  it('lists versions in order', () => {
    expect(changelogVersions(changelog)).toEqual(['Unreleased', '0.3.0', '0.2.0'])
  })

  it('does not treat a version-like string in prose as a heading', () => {
    const tricky = '## [Unreleased]\n\nSee [0.3.0] for details.\n'
    expect(changelogSection(tricky, '0.3.0')).toBeNull()
  })

  it('finds the highest released version and ignores Unreleased', () => {
    expect(highestReleasedVersion(changelog)).toBe('0.3.0')
    expect(highestReleasedVersion('## [Unreleased]\n\n- next\n')).toBeNull()
  })

  it('publishes Unreleased by default and the version section only when it is empty', () => {
    const both = '## [Unreleased]\n\n- next\n\n## [0.3.0]\n\n- shipped\n'
    expect(releaseNotesSection(both, '0.3.0', undefined)).toContain('- next')
    const emptyUnreleased = '## [Unreleased]\n\n## [0.3.0]\n\n- shipped\n'
    expect(releaseNotesSection(emptyUnreleased, '0.3.0', undefined)).toContain('- shipped')
    expect(releaseNotesSection(both, '0.3.0', '0.3.0')).toContain('- shipped')
  })
})

describe('release configuration (P3)', () => {
  it('rejects an unknown channel', () => {
    const result = validateReleaseConfig({ channel: 'nightly' }, '0.3.0')
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/channel/)
  })

  it('rejects a minimum newer than the release', () => {
    const result = validateReleaseConfig({ channel: 'stable', minSupportedVersion: '0.4.0' }, '0.3.0')
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/newer/)
  })

  it('accepts a coherent stable release', () => {
    const result = validateReleaseConfig({ channel: 'stable', minSupportedVersion: '0.2.0' }, '0.3.0')
    expect(result).toEqual({ ok: true, errors: [] })
  })

  it('defaults a missing config to stable with no minimum', () => {
    const root = tempRoot({ 'package.json': '{"version":"0.3.0"}' })
    expect(readReleaseConfig(root)).toEqual({ channel: 'stable', minSupportedVersion: null, signing: {} })
  })
})

describe('release status and bump (P3)', () => {
  it('reports Unreleased-only as a warning, not an error', () => {
    const root = releaseRoot('0.3.0', '# Changelog\n\n## [Unreleased]\n\n- next\n')
    const status = releaseStatus(root)
    expect(status.ok).toBe(true)
    expect(status.warnings.join(' ')).toMatch(/no released section/)
  })

  it('fails when the changelog has nothing for the version and no Unreleased', () => {
    const root = releaseRoot('0.3.0', '# Changelog\n\n## [0.2.0] — 2026-10-01\n\n- old\n')
    const status = releaseStatus(root)
    expect(status.ok).toBe(false)
  })

  it('flags a version that sorts below a released changelog section', () => {
    const root = releaseRoot(
      '0.0.1',
      '# Changelog\n\n## [Unreleased]\n\n- next\n\n## [0.3.0] - 2026-11-12\n\n- shipped\n'
    )
    writeFileSync(
      join(root, 'release.config.json'),
      JSON.stringify({ channel: 'stable', minSupportedVersion: '0.0.1' }, null, 2)
    )
    const status = releaseStatus(root)
    expect(status.ok).toBe(false)
    expect(status.errors.join(' ')).toMatch(/version regression/)
  })

  it('bumps all three version strings and leaves the changelog alone', () => {
    const root = releaseRoot('0.3.0')
    const changelogBefore = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
    const result = bumpVersion(root, '0.4.0')
    expect(result).toEqual({ previous: '0.3.0', next: '0.4.0' })
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).toBe('0.4.0')
    expect(JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).version).toBe('0.4.0')
    expect(readFileSync(join(root, 'src/shared/constants.ts'), 'utf8')).toContain("APP_VERSION = '0.4.0'")
    expect(readFileSync(join(root, 'CHANGELOG.md'), 'utf8')).toBe(changelogBefore)
    expect(versionConsistency(root).ok).toBe(true)
  })

  it('refuses an invalid bump', () => {
    const root = releaseRoot('0.3.0')
    expect(() => bumpVersion(root, '0.4')).toThrow(/not a valid version/)
  })
})

describe('artifact manifest (P3)', () => {
  it('recognises release artifacts and ignores bookkeeping files', () => {
    expect(isArtifactFile('SelfImpulse-Setup-0.3.0.exe')).toBe(true)
    expect(isArtifactFile('latest.yml')).toBe(true)
    expect(isArtifactFile('builder-debug.yml')).toBe(false)
    expect(isArtifactFile('notes.txt')).toBe(false)
  })

  it('hashes every artifact and verifies a clean manifest', async () => {
    const root = releaseRoot('0.3.0')
    const release = join(root, 'release')
    mkdirSync(release, { recursive: true })
    writeFileSync(join(release, 'SelfImpulse-Setup-0.3.0.exe'), 'installer bytes')
    writeFileSync(join(release, 'latest.yml'), 'version: 0.3.0\n')

    const manifest = await buildReleaseManifest({ root, releaseDir: release, commit: 'test' })
    expect(manifest.version).toBe('0.3.0')
    expect(manifest.channel).toBe('stable')
    expect(manifest.artifacts.map((artifact) => artifact.file)).toEqual([
      'SelfImpulse-Setup-0.3.0.exe',
      'latest.yml'
    ])
    expect(formatSha256Sums(manifest).split('\n')[0]).toMatch(/^[0-9a-f]{64} {2}SelfImpulse-Setup-0\.3\.0\.exe$/)
    expect(verifyReleaseManifest(manifest, release).ok).toBe(true)
    expect((await verifyReleaseManifestHashes(manifest, release)).ok).toBe(true)
  })

  it('detects a changed byte and a missing artifact', async () => {
    const root = releaseRoot('0.3.0')
    const release = join(root, 'release')
    mkdirSync(release, { recursive: true })
    writeFileSync(join(release, 'SelfImpulse-Setup-0.3.0.exe'), 'original')
    const manifest = await buildReleaseManifest({ root, releaseDir: release, commit: 'test' })

    writeFileSync(join(release, 'SelfImpulse-Setup-0.3.0.exe'), 'tampered')
    const changed = await verifyReleaseManifestHashes(manifest, release)
    expect(changed.ok).toBe(false)
    expect(changed.errors.join(' ')).toMatch(/sha256 mismatch/)

    rmSync(join(release, 'SelfImpulse-Setup-0.3.0.exe'))
    const missing = verifyReleaseManifest(manifest, release)
    expect(missing.ok).toBe(false)
    expect(missing.errors.join(' ')).toMatch(/missing artifact/)
  })

  it('notices an artifact that the manifest does not list', () => {
    const root = releaseRoot('0.3.0')
    const release = join(root, 'release')
    mkdirSync(release, { recursive: true })
    writeFileSync(join(release, 'SelfImpulse-Setup-0.3.0.exe'), 'listed')
    writeFileSync(join(release, 'SelfImpulse-Setup-0.2.0.exe'), 'stale')
    const manifest = { version: '0.3.0', channel: 'stable', artifacts: [{ file: 'SelfImpulse-Setup-0.3.0.exe', size: 6, sha256: 'x' }] }
    const result = verifyReleaseManifest(manifest, release)
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/not listed/)
  })

  it('lists artifacts without descending into win-unpacked', () => {
    const root = releaseRoot('0.3.0')
    const release = join(root, 'release')
    mkdirSync(join(release, 'win-unpacked'), { recursive: true })
    writeFileSync(join(release, 'win-unpacked', 'SelfImpulse.exe'), 'duplicate')
    writeFileSync(join(release, 'SelfImpulse-Setup-0.3.0.exe'), 'installer')
    writeFileSync(join(release, 'SHA256SUMS.txt'), 'bookkeeping')
    expect(listArtifacts(release)).toEqual(['SelfImpulse-Setup-0.3.0.exe'])
  })
})

describe('signature verdict (P3)', () => {
  const valid = { status: 'Valid', signer: 'CN=SelfImpulse, O=SelfImpulse' }

  it('fails an unsigned artifact when a release requires a signature', () => {
    const result = evaluateSignature({ status: 'NotSigned', signer: null }, { requireSigned: true })
    expect(result.ok).toBe(false)
    expect(result.signed).toBe(false)
  })

  it('passes an unsigned artifact for a development build', () => {
    expect(evaluateSignature({ status: 'NotSigned', signer: null }).ok).toBe(true)
  })

  it('treats PowerShell numeric NotSigned as unsigned unless a signature is required', () => {
    expect(evaluateSignature({ status: 2, signer: null })).toMatchObject({ ok: true, signed: false })
    expect(evaluateSignature({ status: 2, signer: null }, { requireSigned: true })).toMatchObject({ ok: false, signed: false })
  })

  it('fails a signature that does not verify', () => {
    const result = evaluateSignature({ status: 'HashMismatch', signer: 'CN=SelfImpulse' }, {})
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/not valid/)
  })

  it('accepts a valid signature from the configured publisher', () => {
    const result = evaluateSignature(valid, { publisher: 'SelfImpulse' })
    expect(result).toMatchObject({ ok: true, signed: true })
  })

  it('rejects a valid signature from the wrong publisher', () => {
    const result = evaluateSignature(valid, { publisher: 'Someone Else' })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/does not match publisher/)
  })

  it('requires a signer before trusting a non-NotSigned status', () => {
    expect(evaluateSignature({ status: 'Valid', signer: null }, {}).ok).toBe(false)
  })
})