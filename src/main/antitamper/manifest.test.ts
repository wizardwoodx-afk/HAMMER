import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SelfImpulseError } from '@shared/contracts'
import {
  DEFAULT_MANIFEST_FILE_NAME,
  buildManifest,
  buildManifestFromDirectory,
  inspectManifest,
  isSafeManifestPath,
  manifestFingerprint,
  mapFileSource,
  parseManifestBlob,
  protect,
  verifyManifest,
  verifyManifestFs,
  type ManifestVerifyReport
} from './manifest'
import { generateSigningKeyPair } from './signing'
import { utf8 } from './crypto'

const keys = generateSigningKeyPair()
const files = [
  { path: 'app/index.js', bytes: utf8('console.log("boot")') },
  { path: 'app/util.js', bytes: utf8('export const answer = 42') },
  { path: 'package.json', bytes: utf8('{"name":"fixture"}') }
]
const fixedNow = () => new Date('2026-01-02T03:04:05.000Z')

function build(): Uint8Array {
  return buildManifest(files, keys.secretKey, { appId: 'test-app', now: fixedNow })
}

describe('manifest paths', () => {
  it('accepts safe relative forward-slash paths only', () => {
    expect(isSafeManifestPath('app/index.js')).toBe(true)
    expect(isSafeManifestPath('a/b/c.txt')).toBe(true)
    for (const bad of ['', '/abs/x', 'a\\b', '../escape', 'a/../b', 'a//b', './a', 'C:/x', 'a\u0000b']) {
      expect(isSafeManifestPath(bad)).toBe(false)
    }
  })
})

describe('build and verify', () => {
  it('round-trips: a built manifest verifies against the same files', () => {
    const blob = build()
    const report = inspectManifest(blob, mapFileSource(files), keys.publicKey)
    expect(report.ok).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.checkedCount).toBe(files.length)
    expect(report.manifest?.entries.map((entry) => entry.path)).toEqual([
      'app/index.js',
      'app/util.js',
      'package.json'
    ])
    expect(report.manifest?.appId).toBe('test-app')
    expect(report.manifest?.createdAt).toBe('2026-01-02T03:04:05.000Z')
  })

  it('is deterministic for a fixed clock', () => {
    expect(Buffer.from(build()).equals(Buffer.from(build()))).toBe(true)
  })

  it('carries a bounded envelope with a stable fingerprint', () => {
    const blob = build()
    const parsed = parseManifestBlob(blob)
    expect(parsed.canonicalBytes.length).toBeGreaterThan(0)
    expect(manifestFingerprint(blob)).toMatch(/^[0-9a-f]{16}$/)
  })

  it('rejects a different issuer key', () => {
    const other = generateSigningKeyPair()
    const report = inspectManifest(build(), mapFileSource(files), other.publicKey)
    expect(report.ok).toBe(false)
    expect(report.failures.map((failure) => failure.kind)).toContain('signature-invalid')
  })

  it('rejects any flipped byte in the body', () => {
    const blob = build()
    const tampered = Uint8Array.from(blob)
    tampered[Math.floor(tampered.length / 2)]! ^= 0xff
    const report = inspectManifest(tampered, mapFileSource(files), keys.publicKey)
    expect(report.ok).toBe(false)
    expect(['malformed-manifest', 'signature-invalid']).toContain(report.failures[0]?.kind)
  })

  it('rejects a truncated envelope', () => {
    const blob = build()
    const report = inspectManifest(blob.subarray(0, 5), mapFileSource(files), keys.publicKey)
    expect(report.ok).toBe(false)
    expect(report.failures[0]?.kind).toBe('malformed-manifest')
  })

  it('detects missing, resized and changed files', () => {
    const blob = build()
    const missing = inspectManifest(blob, mapFileSource(files.slice(0, 2)), keys.publicKey)
    expect(missing.failures.map((failure) => failure.kind)).toContain('missing-file')

    const resized = inspectManifest(
      blob,
      mapFileSource([...files.slice(0, 2), { path: 'package.json', bytes: utf8('{"name":"fixture"} ') }]),
      keys.publicKey
    )
    expect(resized.failures.map((failure) => failure.kind)).toContain('size-mismatch')

    const changed = inspectManifest(
      blob,
      mapFileSource([...files.slice(0, 2), { path: 'package.json', bytes: utf8('{"name":"fixturf"}') }]),
      keys.publicKey
    )
    expect(changed.failures.map((failure) => failure.kind)).toContain('hash-mismatch')
  })

  it('flags an unlisted file unless explicitly allowed', () => {
    const blob = build()
    const withExtra = [...files, { path: 'app/evil.js', bytes: utf8('require("child_process")') }]
    const strict = inspectManifest(blob, mapFileSource(withExtra), keys.publicKey)
    expect(strict.failures.map((failure) => failure.kind)).toContain('unexpected-file')
    const allowed = inspectManifest(blob, mapFileSource(withExtra), keys.publicKey, {
      allowExtraFiles: true
    })
    expect(allowed.ok).toBe(true)
  })

  it('verifyManifest throws a typed error carrying the failures', () => {
    const blob = build()
    let thrown: unknown
    try {
      verifyManifest(blob, mapFileSource(files.slice(1)), keys.publicKey)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(SelfImpulseError)
    expect((thrown as SelfImpulseError).code).toBe('SIGNATURE_INVALID')
    expect((thrown as SelfImpulseError).details?.['failures']).toBeTruthy()
  })
})

describe('building', () => {
  it('refuses empty input, duplicates and unsafe paths', () => {
    expect(() => buildManifest([], keys.secretKey)).toThrow(SelfImpulseError)
    expect(() =>
      buildManifest([files[0]!, files[0]!], keys.secretKey)
    ).toThrow(/duplicate manifest path/)
    expect(() =>
      buildManifest([{ path: '../escape', bytes: utf8('x') }], keys.secretKey)
    ).toThrow(SelfImpulseError)
  })
})

describe('filesystem verifier', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'si-manifest-'))
    await mkdir(join(dir, 'app'), { recursive: true })
    await writeFile(join(dir, 'app', 'index.js'), 'console.log("boot")')
    await writeFile(join(dir, 'app', 'util.js'), 'export const answer = 42')
    await writeFile(join(dir, 'package.json'), '{"name":"fixture"}')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('builds from a directory and verifies it back', () => {
    const blob = buildManifestFromDirectory(dir, keys.secretKey, { appId: 'test-app' })
    const report = verifyManifestFs(dir, blob, keys.publicKey)
    expect(report.ok).toBe(true)
    expect(report.checkedCount).toBe(3)
  })

  it('detects a modified file and an injected file', async () => {
    const blob = buildManifestFromDirectory(dir, keys.secretKey, { appId: 'test-app' })
    await writeFile(join(dir, 'app', 'util.js'), 'export const answer = 43')
    const modified = verifyManifestFs(dir, blob, keys.publicKey)
    expect(modified.ok).toBe(false)
    expect(modified.failures.map((failure) => failure.kind)).toContain('hash-mismatch')

    await writeFile(join(dir, 'app', 'util.js'), 'export const answer = 42')
    await writeFile(join(dir, 'app', 'shim.js'), 'module.exports = require("child_process")')
    const injected = verifyManifestFs(dir, blob, keys.publicKey)
    expect(injected.ok).toBe(false)
    expect(injected.failures.map((failure) => failure.kind)).toContain('unexpected-file')
  })

  it('skips the shipped manifest blob itself', async () => {
    const blob = buildManifestFromDirectory(dir, keys.secretKey, { appId: 'test-app' })
    await writeFile(join(dir, DEFAULT_MANIFEST_FILE_NAME), blob)
    const report = verifyManifestFs(dir, blob, keys.publicKey)
    expect(report.ok).toBe(true)
  })
})

describe('watchdog', () => {
  it('re-verifies on the injected timer and trips the canary on drift', async () => {
    const handlers: Array<() => void> = []
    const cleared: unknown[] = []
    const trips: string[] = []
    let failing = false
    const verify = (): ManifestVerifyReport => ({
      ok: !failing,
      manifest: null,
      failures: failing
        ? [{ kind: 'hash-mismatch', detail: 'changed', path: 'app/index.js' }]
        : [],
      checkedCount: failing ? 0 : 3,
      verifiedAt: new Date().toISOString()
    })
    const handle = protect({
      verify,
      intervalMs: 1000,
      timer: {
        set: (handler) => {
          handlers.push(handler)
          return handlers.length
        },
        clear: (timer) => {
          cleared.push(timer)
        }
      },
      canary: {
        trip: (id) => {
          trips.push(id)
        }
      }
    })
    expect(handlers).toHaveLength(1)
    handlers[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(handle.ticks).toBe(1)
    expect(handle.violations).toBe(0)

    failing = true
    handlers[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(handle.ticks).toBe(2)
    expect(handle.violations).toBe(1)
    expect(trips).toEqual(['can_watchdog_integrity'])
    expect(handle.lastReport?.ok).toBe(false)

    handle.stop()
    expect(cleared).toHaveLength(1)
  })

  it('rejects a non-positive interval', () => {
    expect(() => protect({ verify: () => ({}) as never, intervalMs: 0 })).toThrow(SelfImpulseError)
  })
})
