/**
 * Release metadata: version consistency, changelog sections, and channel policy.
 *
 * The repository had a manual release checklist but nothing that failed when the
 * three version strings drifted apart, or when a changelog section was missing
 * for the version being shipped. This module is the mechanical part of that
 * checklist; it never edits the changelog, because release notes are prose and
 * must be reviewed by a person.
 *
 * Commands:
 *   node scripts/release.mjs status [--strict] [--json]
 *   node scripts/release.mjs notes [version]
 *   node scripts/release.mjs version <x.y.z>
 *   node scripts/release.mjs channel <stable|beta>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
export const CHANNELS = ['stable', 'beta']

export function isValidVersion(version) {
  return typeof version === 'string' && SEMVER.test(version)
}

/** Numeric comparison of stable x.y.z; prerelease suffixes sort below the release. */
export function compareVersions(a, b) {
  const pa = String(a).split('-')[0].split('.').map(Number)
  const pb = String(b).split('-')[0].split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if (pa[index] !== pb[index]) return pa[index] - pb[index]
  }
  if (a === b) return 0
  return String(a).includes('-') ? -1 : 1
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function releaseConfigPath(root = ROOT) {
  return join(root, 'release.config.json')
}

export function readReleaseConfig(root = ROOT) {
  const path = releaseConfigPath(root)
  if (!existsSync(path)) {
    return { channel: 'stable', minSupportedVersion: null, signing: {} }
  }
  const config = readJson(path)
  return {
    channel: config.channel ?? 'stable',
    minSupportedVersion: config.minSupportedVersion ?? null,
    signing: config.signing ?? {}
  }
}

export function validateReleaseConfig(config, version) {
  const errors = []
  if (!CHANNELS.includes(config.channel)) {
    errors.push(`channel must be one of ${CHANNELS.join(', ')} (got ${String(config.channel)})`)
  }
  if (config.minSupportedVersion !== null && !isValidVersion(config.minSupportedVersion)) {
    errors.push(`minSupportedVersion is not a version: ${String(config.minSupportedVersion)}`)
  }
  if (
    isValidVersion(config.minSupportedVersion) &&
    isValidVersion(version) &&
    compareVersions(config.minSupportedVersion, version) > 0
  ) {
    errors.push(
      `minSupportedVersion ${config.minSupportedVersion} is newer than the release ${version}`
    )
  }
  return { ok: errors.length === 0, errors }
}

export function versionSources(root = ROOT) {
  const pkg = readJson(join(root, 'package.json'))
  const lock = readJson(join(root, 'package-lock.json'))
  const constants = readFileSync(join(root, 'src/shared/constants.ts'), 'utf8')
  const appVersion = constants.match(/export const APP_VERSION = '([^']+)'/)?.[1] ?? null
  return [
    { file: 'package.json', version: pkg.version },
    { file: 'package-lock.json', version: lock.version },
    { file: 'package-lock.json .packages[""]', version: lock.packages?.['']?.version ?? null },
    { file: 'src/shared/constants.ts APP_VERSION', version: appVersion }
  ]
}

export function versionConsistency(root = ROOT) {
  const sources = versionSources(root)
  const versions = [...new Set(sources.map((entry) => entry.version).filter(Boolean))]
  const errors = []
  if (versions.length === 0) errors.push('no version found')
  if (versions.length > 1) {
    errors.push(`version drift: ${sources.map((s) => `${s.file}=${s.version}`).join(', ')}`)
  }
  for (const source of sources) {
    if (source.version && !isValidVersion(source.version)) {
      errors.push(`${source.file} is not a valid version: ${source.version}`)
    }
  }
  return { ok: errors.length === 0, version: versions[0] ?? null, sources, errors }
}

/**
 * Extract one `## [x]` section from Keep-a-Changelog markdown. The returned
 * text excludes the heading and stops at the next level-2 heading.
 */
export function changelogSection(changelog, version) {
  const lines = String(changelog).split(/\r?\n/)
  const heading = new RegExp(`^##\\s+\\[${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`)
  const start = lines.findIndex((line) => heading.test(line))
  if (start === -1) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^##\s+/.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

export function changelogVersions(changelog) {
  return [...String(changelog).matchAll(/^##\s+\[([^\]]+)\]/gm)].map((match) => match[1])
}

export function hasUnreleased(changelog) {
  return /^##\s+\[Unreleased\]/m.test(String(changelog))
}

/** Highest version with a released `## [x]` section; Unreleased is ignored. */
export function highestReleasedVersion(changelog) {
  const versions = changelogVersions(changelog)
    .filter((version) => version !== 'Unreleased' && isValidVersion(version))
    .sort(compareVersions)
  return versions.length > 0 ? versions[versions.length - 1] : null
}

/**
 * The changelog section to publish as the release body. Without an explicit
 * version, Unreleased wins and the released section for `version` is only the
 * fallback when Unreleased is empty. An explicit version selects that section
 * (and falls back to Unreleased when it does not exist, as notes always did).
 */
export function releaseNotesSection(changelog, version, explicitVersion) {
  if (explicitVersion !== undefined) {
    return changelogSection(changelog, explicitVersion) ?? changelogSection(changelog, 'Unreleased')
  }
  return changelogSection(changelog, 'Unreleased') || changelogSection(changelog, version)
}

export function releaseStatus(root = ROOT) {
  const pkg = readJson(join(root, 'package.json'))
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  const versions = versionConsistency(root)
  const config = readReleaseConfig(root)
  const version = versions.version ?? pkg.version ?? ''
  const configCheck = validateReleaseConfig(config, version)
  const released = version ? changelogSection(changelog, version) : null
  const unreleased = changelogSection(changelog, 'Unreleased')
  const errors = [...versions.errors, ...configCheck.errors]

  // The version must move forward: a package version below a version already
  // released in the changelog is a semver regression (0.3.0 shipped, 0.0.1 now).
  const highest = highestReleasedVersion(changelog)
  if (isValidVersion(version) && highest !== null && compareVersions(version, highest) < 0) {
    errors.push(
      `version regression: ${version} is lower than the released changelog version ${highest}; the next release must sort above it`
    )
  }

  const warnings = []
  if (!released) {
    warnings.push(
      `CHANGELOG.md has no released section for ${version}; notes are still under Unreleased`
    )
  }
  if (!hasUnreleased(changelog)) {
    warnings.push('CHANGELOG.md has no Unreleased section for the next change')
  }
  if (!unreleased && !released) {
    errors.push(`CHANGELOG.md has no section for ${version} and no Unreleased section`)
  }
  if (config.channel === 'stable' && !isValidVersion(version)) {
    errors.push('stable channel requires a valid x.y.z version')
  }

  return {
    ok: errors.length === 0,
    version,
    channel: config.channel,
    minSupportedVersion: config.minSupportedVersion,
    publisher: config.signing?.publisherName ?? null,
    changelog: { released: Boolean(released), unreleased: Boolean(unreleased) },
    errors,
    warnings
  }
}

function replaceOnce(text, search, replacement, label) {
  if (!text.includes(search)) {
    throw new Error(`${label}: expected to find ${JSON.stringify(search)}`)
  }
  return text.replace(search, replacement)
}

/** Bump the three version strings. The changelog is deliberately untouched. */
export function bumpVersion(root, next) {
  if (!isValidVersion(next)) throw new Error(`not a valid version: ${next}`)

  const pkgPath = join(root, 'package.json')
  const pkg = readJson(pkgPath)
  const previous = pkg.version
  pkg.version = next
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)

  const lockPath = join(root, 'package-lock.json')
  const lockText = readFileSync(lockPath, 'utf8')
  const lock = JSON.parse(lockText)
  lock.version = next
  if (lock.packages?.['']) lock.packages[''].version = next
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  const constantsPath = join(root, 'src/shared/constants.ts')
  const constants = readFileSync(constantsPath, 'utf8')
  writeFileSync(
    constantsPath,
    replaceOnce(constants, `export const APP_VERSION = '${previous}'`, `export const APP_VERSION = '${next}'`, 'constants.ts')
  )

  return { previous, next }
}

export function writeChannel(root, channel) {
  if (!CHANNELS.includes(channel)) {
    throw new Error(`channel must be one of ${CHANNELS.join(', ')}`)
  }
  const path = releaseConfigPath(root)
  const current = readReleaseConfig(root)
  const next = { ...current, channel }
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`)
  return next
}

function usage() {
  return `Usage:
  node scripts/release.mjs status [--strict] [--json]
  node scripts/release.mjs notes [version]
  node scripts/release.mjs version <x.y.z>
  node scripts/release.mjs channel <${CHANNELS.join('|')}>`
}

function main(argv) {
  const [command, ...rest] = argv
  const flags = rest.filter((arg) => arg.startsWith('--'))
  const positional = rest.filter((arg) => !arg.startsWith('--'))

  if (command === 'status') {
    const status = releaseStatus(ROOT)
    if (flags.includes('--json')) {
      console.log(JSON.stringify(status, null, 2))
    } else {
      console.log(`version   ${status.version}`)
      console.log(`channel   ${status.channel}`)
      console.log(`changelog released=${status.changelog.released} unreleased=${status.changelog.unreleased}`)
      for (const warning of status.warnings) console.log(`warning   ${warning}`)
      for (const error of status.errors) console.log(`error     ${error}`)
      console.log(status.ok ? 'status    OK' : 'status    FAILED')
    }
    if (flags.includes('--strict') && !status.ok) process.exitCode = 1
    return
  }

  if (command === 'notes') {
    const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8')
    const requested = positional[0]
    const version = requested ?? releaseStatus(ROOT).version
    const section = releaseNotesSection(changelog, version, requested)
    if (!section) {
      console.error(`no changelog section for ${version}`)
      process.exitCode = 1
      return
    }
    console.log(section)
    return
  }

  if (command === 'version') {
    const next = positional[0]
    if (!next) {
      console.error(usage())
      process.exitCode = 1
      return
    }
    const result = bumpVersion(ROOT, next)
    console.log(`version   ${result.previous} -> ${result.next}`)
    console.log('next      move the Unreleased changelog section under the new version and date it')
    return
  }

  if (command === 'channel') {
    const channel = positional[0]
    if (!channel) {
      console.error(usage())
      process.exitCode = 1
      return
    }
    console.log(`channel   ${writeChannel(ROOT, channel).channel}`)
    return
  }

  console.error(usage())
  process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}