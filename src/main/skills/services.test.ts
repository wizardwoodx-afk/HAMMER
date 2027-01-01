/**
 * SelfImpulse — the skills composition root tests: first-boot signing,
 * idempotent bundled installs, a full run lifecycle through the wired
 * registry, and the persisted signing-key document.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BUNDLED_SKILLS,
  SIGNING_KEY_FILE,
  createSkillsServices,
  loadOrCreateSigningKey
} from './index'
import { canonicalManifestString, parseSkillMarkdown, parseSteps } from './index'
import { keyFingerprint, verifyManifest } from './index'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Fresh tmp dir for a test. */
async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-skills-services-'))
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

describe('loadOrCreateSigningKey', () => {
  it('generates and persists a fresh keypair on first call', async () => {
    const dir = await makeTmpDir()
    const key = await loadOrCreateSigningKey(dir)
    expect(key.privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----/)
    expect(key.publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----/)
    expect(key.fingerprint).toBe(keyFingerprint(key.publicKeyPem))

    const doc = JSON.parse(await readFile(join(dir, SIGNING_KEY_FILE), 'utf8')) as {
      siVersion: number
      value: { privateKeyPem: string; publicKeyPem: string; fingerprint: string }
    }
    expect(doc.siVersion).toBe(1)
    expect(doc.value.privateKeyPem).toBe(key.privateKeyPem)
    expect(doc.value.fingerprint).toBe(key.fingerprint)
  })

  it('returns the persisted key on second call (no duplication, no rotation)', async () => {
    const dir = await makeTmpDir()
    const first = await loadOrCreateSigningKey(dir)
    const second = await loadOrCreateSigningKey(dir)
    expect(second.privateKeyPem).toBe(first.privateKeyPem)
    expect(second.publicKeyPem).toBe(first.publicKeyPem)
    expect(second.fingerprint).toBe(first.fingerprint)
    const files = await readdir(dir)
    expect(files).toEqual([SIGNING_KEY_FILE])
  })

  it('recomputes a tampered fingerprint to the true value and persists it', async () => {
    const dir = await makeTmpDir()
    const first = await loadOrCreateSigningKey(dir)
    // Tamper: write a wrong fingerprint into the envelope value.
    const raw = JSON.parse(await readFile(join(dir, SIGNING_KEY_FILE), 'utf8')) as {
      value: { privateKeyPem: string; publicKeyPem: string; fingerprint: string; createdAt: string }
    }
    raw.value.fingerprint = '0'.repeat(64)
    await writeFile(join(dir, SIGNING_KEY_FILE), JSON.stringify(raw), 'utf8')

    const healed = await loadOrCreateSigningKey(dir)
    expect(healed.fingerprint).toBe(first.fingerprint)
    const after = JSON.parse(await readFile(join(dir, SIGNING_KEY_FILE), 'utf8')) as {
      value: { fingerprint: string }
    }
    expect(after.value.fingerprint).toBe(first.fingerprint)
  })
})

describe('createSkillsServices — first boot', () => {
  it('installs every bundled skill signed with the first-boot key', async () => {
    const storeDir = await makeTmpDir()
    const services = await createSkillsServices(storeDir)

    expect(services.installed).toHaveLength(BUNDLED_SKILLS.length)
    expect(services.installed).toEqual(BUNDLED_SKILLS.map((s) => s.name))
    expect(services.signingFingerprint).toBe(keyFingerprint(services.signingPublicKey))

    const list = await services.registry.list()
    expect(list).toHaveLength(12)
    for (const manifest of list) {
      expect(manifest.verified).toBe(true)
      expect(manifest.signedBy).toBe(services.signingFingerprint)
      // Every stored signature verifies against the first-boot public key.
      expect(
        verifyManifest(
          canonicalManifestString({
            name: manifest.name,
            version: manifest.version,
            title: manifest.title,
            purpose: manifest.purpose,
            requiresTools: manifest.requiresTools,
            rings: manifest.rings
          }),
          manifest.signature,
          services.signingPublicKey
        )
      ).toBe(true)
    }
  })

  it('writes the documented layout under the store directory', async () => {
    const storeDir = await makeTmpDir()
    await createSkillsServices(storeDir)
    const root = await readdir(storeDir)
    expect(root).toContain(SIGNING_KEY_FILE)
    expect(root).toContain('skills')
    const skillsDir = await readdir(join(storeDir, 'skills'))
    // Exactly one file per bundled skill. runs.json is written lazily on
    // the first recorded run, so it is legitimately absent on a fresh boot.
    expect(skillsDir).toHaveLength(BUNDLED_SKILLS.length)
    for (const skill of BUNDLED_SKILLS) {
      expect(skillsDir).toContain(`${skill.name}.skill.json`)
    }
  })
})

describe('createSkillsServices — second boot (idempotence)', () => {
  it('does not duplicate or reinstall anything on the same store', async () => {
    const storeDir = await makeTmpDir()
    const first = await createSkillsServices(storeDir)
    const idsFirst = (await first.registry.list()).map((m) => `${m.name}@${m.id}`)

    const second = await createSkillsServices(storeDir)
    expect(second.installed).toEqual([])
    const idsSecond = (await second.registry.list()).map((m) => `${m.name}@${m.id}`)
    expect(idsSecond.sort()).toEqual([...idsFirst].sort())
    expect((await second.registry.list())).toHaveLength(12)

    // The signing key survived: same fingerprint on both boots.
    expect(second.signingFingerprint).toBe(first.signingFingerprint)
    expect(second.signingPublicKey).toBe(first.signingPublicKey)

    // A third boot is equally stable.
    const third = await createSkillsServices(storeDir)
    expect(third.installed).toEqual([])
    expect(await third.registry.stats()).toEqual(await second.registry.stats())
  })

  it('boots from a store whose bundled skills were removed by a user', async () => {
    const storeDir = await makeTmpDir()
    const first = await createSkillsServices(storeDir)
    // The user uninstalls two skills.
    await first.registry.uninstall('inbox-zero-triage')
    await first.registry.uninstall('spend-review')

    // Second boot re-installs exactly the missing two, keeps the rest.
    const second = await createSkillsServices(storeDir)
    expect(second.installed.sort()).toEqual(['inbox-zero-triage', 'spend-review'])
    expect((await second.registry.list())).toHaveLength(12)
  })
})

describe('createSkillsServices — a full run lifecycle end to end', () => {
  it('runs an installed bundled skill start → progress → complete', async () => {
    const storeDir = await makeTmpDir()
    const services = await createSkillsServices(storeDir)
    const registry = services.registry

    const manifest = (await registry.list()).find((m) => m.name === 'inbox-zero-triage')
    expect(manifest).toBeDefined()
    const pkg = await registry.get(manifest?.id ?? '')
    expect(pkg).not.toBeNull()
    const stepsTotal = parseSteps(pkg?.body ?? '').length
    expect(pkg?.stepsTotal).toBe(stepsTotal)

    const run = await registry.runStart(manifest?.id ?? '', 'srun_0000000000boot01')
    expect(run.stepsTotal).toBe(stepsTotal)
    expect(run.status).toBe('running')

    for (let done = 1; done <= stepsTotal; done++) {
      const progressed = await registry.runProgress(run.id, done)
      expect(progressed.stepsDone).toBe(done)
    }
    const completed = await registry.runEnd(run.id, 'completed')
    expect(completed.status).toBe('completed')
    expect(completed.endedAt).not.toBeNull()

    // The settled run survives a registry reload over the same store.
    const reloaded = await createSkillsServices(storeDir)
    const runs = await reloaded.registry.listRuns('inbox-zero-triage')
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ status: 'completed', stepsDone: stepsTotal })
    expect(await reloaded.registry.stats()).toMatchObject({
      skills: 12,
      runs: 1,
      runsByStatus: { running: 0, completed: 1, failed: 0, aborted: 0 }
    })
  })

  it('rejects lifecycle abuse through the wired registry', async () => {
    const storeDir = await makeTmpDir()
    const services = await createSkillsServices(storeDir)
    const manifest = (await services.registry.list())[0]
    expect(manifest).toBeDefined()

    const run = await services.registry.runStart(manifest.id, 'srun_0000000000boot02')
    await services.registry.runEnd(run.id, 'aborted')
    await expectReject(services.registry.runProgress(run.id, 1), 'CONFLICT')
    await expectReject(services.registry.runEnd(run.id, 'completed'), 'CONFLICT')
  })
})
