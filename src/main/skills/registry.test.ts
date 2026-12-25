/**
 * SelfImpulse — the signed-skill registry tests: install gating (the
 * signature is the ONLY door), version history, uninstall and the run
 * lifecycle with persistence.
 *
 * The install-order security property is exercised adversarially: an
 * unsigned package, a tampered signature and a foreign key must each be
 * rejected BEFORE anything is stored — there is no observable state
 * change for a rejected install.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SkillRegistry, SKILL_FILE_SUFFIX, skillFileName } from './registry'
import {
  canonicalManifestString,
  parseSteps,
  parseSkillMarkdown
} from './manifest'
import { generateSkillKey, keyFingerprint, signManifest } from './signing'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Fresh tmp dir for a test. */
async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-skills-'))
}

/** A deterministic clock starting at T0. */
const T0 = 1_700_000_000_000
function testClock(): { now: () => number; advance: (ms: number) => void } {
  let current = T0
  return { now: () => current, advance: (ms: number) => (current += ms) }
}

/** Assert a promise rejects with a SelfImpulseError of the given code. */
async function expectReject(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
  } catch (e) {
    expect(isSelfImpulseError(e)).toBe(true)
    expect((e as SelfImpulseError).code).toBe(code)
    return
  }
  throw new Error(`expected the call to reject with ${code}, but it resolved`)
}

/** A full, valid package body with `steps` task-list steps. */
function packageBody(steps = 5): string {
  const lines = ['', '# Steps', '']
  for (let i = 1; i <= steps; i++) {
    lines.push(`- [ ] Step ${i}: do the thing number ${i} with a tool.`)
  }
  return lines.join('\n')
}

/** A valid signed package: markdown + signature + public key. */
function signedPackage(
  key: ReturnType<typeof generateSkillKey>,
  overrides: { name?: string; version?: string; purpose?: string; body?: string } = {}
): { markdown: string; signature: string; publicKeyPem: string } {
  const markdown = [
    '---',
    `name: ${overrides.name ?? 'demo-skill'}`,
    `version: ${overrides.version ?? '1.0.0'}`,
    'title: Demo Skill',
    `purpose: ${overrides.purpose ?? 'A purpose statement long enough to pass the rules.'}`,
    'tools: fs.read, fs.write',
    'rings: ring1',
    '---',
    overrides.body ?? packageBody()
  ].join('\n')
  const fields = parseSkillMarkdown(markdown).fields
  const canonical = canonicalManifestString(fields)
  return {
    markdown,
    signature: signManifest(canonical, key.privateKeyPem),
    publicKeyPem: key.publicKeyPem
  }
}

describe('SkillRegistry — install gating', () => {
  it('refuses an unsigned package with SIGNATURE_INVALID and installs nothing', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    await expectReject(registry.install(pkg.markdown, '', key.publicKeyPem), 'SIGNATURE_INVALID')
    await expectReject(
      registry.install(pkg.markdown, '   ', key.publicKeyPem),
      'SIGNATURE_INVALID'
    )
    expect(await registry.list()).toEqual([])
    expect(await registry.has('demo-skill')).toBe(false)
    // Nothing that looks like a skill file was written by a rejected install.
    const files = await readdir(dir)
    expect(files.filter((f) => f.endsWith(SKILL_FILE_SUFFIX))).toEqual([])
  })

  it('refuses a package with no verifying public key', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    await expectReject(registry.install(pkg.markdown, pkg.signature, ''), 'SIGNATURE_INVALID')
    expect(await registry.list()).toEqual([])
  })

  it('refuses a bad signature (tampered canonical) and installs nothing', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    // A signature over a DIFFERENT canonical string — verifies nowhere.
    const other = signedPackage(key, { name: 'other-skill' })
    await expectReject(
      registry.install(pkg.markdown, other.signature, key.publicKeyPem),
      'SIGNATURE_INVALID'
    )
    expect(await registry.list()).toEqual([])
    expect(await registry.has('demo-skill')).toBe(false)
  })

  it('refuses a signature made with a foreign key', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const signer = generateSkillKey()
    const verifier = generateSkillKey()
    const pkg = signedPackage(signer)
    await expectReject(
      registry.install(pkg.markdown, pkg.signature, verifier.publicKeyPem),
      'SIGNATURE_INVALID'
    )
    expect(await registry.list()).toEqual([])
  })

  it('verifies the signature BEFORE field validation (a well-signed bad manifest is INVALID_INPUT)', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    // Kebab violation + still perfectly signable (it is just a string).
    const pkg = signedPackage(key, { name: 'Not Kebab' })
    await expectReject(registry.install(pkg.markdown, pkg.signature, key.publicKeyPem), 'INVALID_INPUT')
    expect(await registry.list()).toEqual([])
    // A signature-invalid package with a bad name reports SIGNATURE_INVALID,
    // not the field issue — the gate runs first.
    const badSig = 'AAAA'.repeat(16)
    await expectReject(
      registry.install(pkg.markdown, badSig, key.publicKeyPem),
      'SIGNATURE_INVALID'
    )
  })

  it('refuses a body without parseable steps', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key, { body: '\n# Steps\n\nOnly prose, no list items at all.\n' })
    await expectReject(registry.install(pkg.markdown, pkg.signature, key.publicKeyPem), 'INVALID_INPUT')
    expect(await registry.list()).toEqual([])
  })

  it('refuses structurally broken packages', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    await expectReject(
      registry.install('no frontmatter here', 'sig', key.publicKeyPem),
      'INVALID_INPUT'
    )
    await expectReject(registry.install('', 'sig', key.publicKeyPem), 'INVALID_INPUT')
    expect(await registry.list()).toEqual([])
  })
})

describe('SkillRegistry — successful installs', () => {
  it('installs a validly signed skill, records verified=true and the signer fingerprint', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const registry = new SkillRegistry({ dir, now: clock.now })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)

    expect(manifest.id).toMatch(/^skl_[0-9a-z]{10,32}$/)
    expect(manifest.name).toBe('demo-skill')
    expect(manifest.version).toBe('1.0.0')
    expect(manifest.verified).toBe(true)
    expect(manifest.signedBy).toBe(keyFingerprint(key.publicKeyPem))
    expect(manifest.signature).toBe(pkg.signature)
    expect(manifest.installedAt).toBe(new Date(T0).toISOString())
    expect(manifest.requiresTools).toEqual(['fs.read', 'fs.write'])
    expect(manifest.rings).toEqual(['ring1'])

    // Persisted one file per skill with the documented suffix.
    const entries = await readdir(dir)
    expect(entries).toContain(skillFileName('demo-skill'))
    expect(skillFileName('demo-skill')).toBe(`demo-skill${SKILL_FILE_SUFFIX}`)
    // get() returns manifest + body + stepsTotal from the body task list.
    const got = await registry.get(manifest.id)
    expect(got?.stepsTotal).toBe(parseSteps(packageBody()).length)
    expect(got?.body).toContain('Step 1')
    expect(await registry.has('demo-skill')).toBe(true)
    // Locate by id AND by name.
    expect((await registry.get('demo-skill'))?.manifest.id).toBe(manifest.id)
  })

  it('rejects a same name+version reinstall with CONFLICT (history versions too)', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const v1 = signedPackage(key, { version: '1.0.0' })
    await registry.install(v1.markdown, v1.signature, key.publicKeyPem)

    const sameAgain = signedPackage(key, { version: '1.0.0' })
    await expectReject(
      registry.install(sameAgain.markdown, sameAgain.signature, key.publicKeyPem),
      'CONFLICT'
    )
    // Upgrading to 1.1.0 works, then reinstalling 1.0.0 (now in history) is
    // also a CONFLICT.
    const v2 = signedPackage(key, { version: '1.1.0' })
    await registry.install(v2.markdown, v2.signature, key.publicKeyPem)
    const oldVersion = signedPackage(key, { version: '1.0.0' })
    await expectReject(
      registry.install(oldVersion.markdown, oldVersion.signature, key.publicKeyPem),
      'CONFLICT'
    )
    expect((await registry.list()).map((m) => m.version)).toEqual(['1.1.0'])
  })

  it('keeps the id stable across a version upgrade and records history', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const registry = new SkillRegistry({ dir, now: clock.now })
    const key = generateSkillKey()
    const v1 = signedPackage(key, { version: '1.0.0' })
    const first = await registry.install(v1.markdown, v1.signature, key.publicKeyPem)
    clock.advance(60_000)
    const v2 = signedPackage(key, { version: '2.0.0' })
    const second = await registry.install(v2.markdown, v2.signature, key.publicKeyPem)

    expect(second.id).toBe(first.id)
    expect(second.installedAt > first.installedAt).toBe(true)
    const versions = await registry.versions('demo-skill')
    expect(versions.map((v) => v.version)).toEqual(['2.0.0', '1.0.0'])
    expect(versions[1]?.body).toContain('Step 1')
    // Different names may coexist; list is name-ordered.
    const other = signedPackage(key, { name: 'aaa-skill' })
    await registry.install(other.markdown, other.signature, key.publicKeyPem)
    expect((await registry.list()).map((m) => m.name)).toEqual(['aaa-skill', 'demo-skill'])
  })

  it('uninstalls a skill (by id and by name) and removes its file', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)

    await registry.uninstall(manifest.id)
    expect(await registry.has('demo-skill')).toBe(false)
    expect(await registry.get(manifest.id)).toBeNull()
    expect(await readdir(dir)).not.toContain(skillFileName('demo-skill'))
    await expectReject(registry.uninstall('demo-skill'), 'NOT_FOUND')

    // Reinstall by name after uninstall is a fresh id.
    const again = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)
    expect(again.id).not.toBe(manifest.id)
    await registry.uninstall('demo-skill')
    expect(await registry.list()).toEqual([])
  })
})

describe('SkillRegistry — run lifecycle', () => {
  it('runStart opens a run with stepsTotal parsed from the body', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)

    const runId = 'srun_0000000000aaaaa'
    const run = await registry.runStart(manifest.id, runId)
    expect(run.id).toMatch(/^skr_[0-9a-z]{10,32}$/)
    expect(run.skillId).toBe(manifest.id)
    expect(run.runId).toBe(runId)
    expect(run.status).toBe('running')
    expect(run.stepsDone).toBe(0)
    expect(run.stepsTotal).toBe(5)
    expect(run.endedAt).toBeNull()
    expect(run.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('runStart validates the run id and the skill', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)

    await expectReject(registry.runStart(manifest.id, ''), 'INVALID_INPUT')
    await expectReject(registry.runStart(manifest.id, '   '), 'INVALID_INPUT')
    await expectReject(registry.runStart('skl_missing00000', 'srun_0000000000bbbbb'), 'NOT_FOUND')
  })

  it('runProgress advances within bounds and rejects beyond them', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)
    const run = await registry.runStart(manifest.id, 'srun_0000000000ccccc')

    const mid = await registry.runProgress(run.id, 3)
    expect(mid.stepsDone).toBe(3)
    const full = await registry.runProgress(run.id, 5)
    expect(full.stepsDone).toBe(5)
    await expectReject(registry.runProgress(run.id, 6), 'INVALID_INPUT')
    await expectReject(registry.runProgress(run.id, -1), 'INVALID_INPUT')
    await expectReject(registry.runProgress(run.id, 2.5), 'INVALID_INPUT')
    await expectReject(registry.runProgress('skr_missing000000', 1), 'NOT_FOUND')
  })

  it('runEnd settles a run exactly once; settled runs are immutable', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const registry = new SkillRegistry({ dir, now: clock.now })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)

    const run = await registry.runStart(manifest.id, 'srun_0000000000ddddd')
    await registry.runProgress(run.id, 5)
    clock.advance(1_000)
    const done = await registry.runEnd(run.id, 'completed')
    expect(done.status).toBe('completed')
    expect(done.endedAt).not.toBeNull()

    await expectReject(registry.runProgress(run.id, 1), 'CONFLICT')
    await expectReject(registry.runEnd(run.id, 'failed'), 'CONFLICT')

    // A failed run and an aborted run follow the same rules.
    const failedRun = await registry.runStart(manifest.id, 'srun_0000000000eeeee')
    expect((await registry.runEnd(failedRun.id, 'failed')).status).toBe('failed')
    const abortedRun = await registry.runStart(manifest.id, 'srun_0000000000fffff')
    expect((await registry.runEnd(abortedRun.id, 'aborted')).status).toBe('aborted')
    await expectReject(registry.runEnd('skr_missing000000', 'completed'), 'NOT_FOUND')
  })

  it('run() and listRuns() filter by skill, newest first', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const registry = new SkillRegistry({ dir, now: clock.now })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const other = signedPackage(key, { name: 'other-skill' })
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)
    const otherManifest = await registry.install(other.markdown, other.signature, key.publicKeyPem)

    const first = await registry.runStart(manifest.id, 'srun_000000000011111')
    clock.advance(5_000)
    const second = await registry.runStart(manifest.id, 'srun_000000000022222')
    clock.advance(5_000)
    await registry.runStart(otherManifest.id, 'srun_000000000033333')

    expect((await registry.run(first.id))?.id).toBe(first.id)
    expect(await registry.run('skr_missing000000')).toBeNull()

    const demoRuns = await registry.listRuns(manifest.id)
    expect(demoRuns.map((r) => r.id)).toEqual([second.id, first.id])
    const demoRunsByName = await registry.listRuns('demo-skill')
    expect(demoRunsByName).toHaveLength(2)
    const all = await registry.listRuns()
    expect(all).toHaveLength(3)
    expect(all[0]?.skillId).toBe(otherManifest.id)
    // A skill with no runs lists empty.
    expect(await registry.listRuns('skl_missing00000')).toEqual([])
  })

  it('stats() counts skills, versions and runs by status', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)
    const v2 = signedPackage(key, { version: '2.0.0' })
    await registry.install(v2.markdown, v2.signature, key.publicKeyPem)

    const r1 = await registry.runStart(manifest.id, 'srun_0000000000aaaaa')
    const r2 = await registry.runStart(manifest.id, 'srun_0000000000bbbbb')
    await registry.runEnd(r1.id, 'completed')
    await registry.runEnd(r2.id, 'failed')

    expect(await registry.stats()).toEqual({
      skills: 1,
      versions: 2,
      runs: 2,
      runsByStatus: { running: 0, completed: 1, failed: 1, aborted: 0 }
    })
  })
})

describe('SkillRegistry — persistence + self-healing load', () => {
  it('round trips skills, versions, runs through disk', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const first = new SkillRegistry({ dir, now: clock.now })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await first.install(pkg.markdown, pkg.signature, key.publicKeyPem)
    const v2 = signedPackage(key, { version: '1.1.0' })
    await first.install(v2.markdown, v2.signature, key.publicKeyPem)
    const run = await first.runStart(manifest.id, 'srun_0000000000zzzzz')
    await first.runProgress(run.id, 2)
    await first.runEnd(run.id, 'completed')

    const reopened = new SkillRegistry({ dir, now: clock.now })
    const list = await reopened.list()
    expect(list).toHaveLength(1)
    expect(list[0]?.version).toBe('1.1.0')
    expect(list[0]?.id).toBe(manifest.id)
    expect((await reopened.versions('demo-skill')).map((v) => v.version)).toEqual(['1.1.0', '1.0.0'])
    const runs = await reopened.listRuns('demo-skill')
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ status: 'completed', stepsDone: 2, stepsTotal: 5 })
    expect(await reopened.stats()).toEqual(await first.stats())
  })

  it('skips a corrupt skill file and boots with the intact packages', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const good = signedPackage(key)
    await registry.install(good.markdown, good.signature, key.publicKeyPem)
    const other = signedPackage(key, { name: 'broken-skill' })
    await registry.install(other.markdown, other.signature, key.publicKeyPem)

    // Corrupt one skill file on disk.
    await writeFile(join(dir, skillFileName('broken-skill')), 'definitely not json', 'utf8')

    const reopened = new SkillRegistry({ dir })
    const names = (await reopened.list()).map((m) => m.name)
    expect(names).toEqual(['demo-skill'])
    expect(await reopened.has('broken-skill')).toBe(false)
  })

  it('quarantines a corrupt runs document and boots with an empty run list', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    const manifest = await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)
    const run = await registry.runStart(manifest.id, 'srun_0000000000qqqqq')
    expect((await registry.listRuns()).length).toBeGreaterThan(0)

    await writeFile(join(dir, 'runs.json'), '{{{ broken', 'utf8')
    const reopened = new SkillRegistry({ dir })
    expect(await reopened.listRuns()).toEqual([])
    // The registry remains usable after quarantine.
    const fresh = await reopened.runStart(manifest.id, 'srun_0000000000rrrrr')
    expect(fresh.status).toBe('running')
  })

  it('persists the storage envelope (siVersion) around skill documents', async () => {
    const dir = await makeTmpDir()
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const pkg = signedPackage(key)
    await registry.install(pkg.markdown, pkg.signature, key.publicKeyPem)

    const raw = JSON.parse(await readFile(join(dir, skillFileName('demo-skill')), 'utf8')) as {
      siVersion: number
      value: { name: string; current: { name: string; verified: boolean } }
    }
    expect(raw.siVersion).toBe(1)
    expect(raw.value.name).toBe('demo-skill')
    expect(raw.value.current.verified).toBe(true)
  })
})
