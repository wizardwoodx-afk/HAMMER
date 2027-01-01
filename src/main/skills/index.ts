/**
 * SelfImpulse — the skills module public API.
 *
 * Composition root for the signed-skill subsystem:
 *
 * - The barrel: everything a consumer needs — the manifest format
 *   (parser, validator, canonical form), the Ed25519 signing
 *   primitives, the registry, and the bundled first-party catalog.
 * - **`createSkillsServices(storeDir)`** — the one-call bootstrap:
 *   loads (or generates on first boot) a local Ed25519 signing key,
 *   persisted under `storeDir/signing-key.json`, then installs every
 *   bundled skill SIGNED with that key, marked verified, idempotently
 *   — a same name+version reinstall is detected and skipped, so
 *   second boots change nothing.
 *
 * Layout produced under `storeDir`:
 *
 * ```
 * signing-key.json     first-boot Ed25519 keypair (PEMs + fingerprint)
 * skills/              the registry directory (one file per skill + runs)
 * ```
 *
 * The first-boot key signs the LOCAL copy of the bundled skills —
 * trust is anchored at the machine that booted, which is the honest
 * model for locally bundled defaults; remotely imported skills must
 * arrive with their author's key and signature.
 *
 * Public surface: `createSkillsServices`, `SkillsServices`,
 * `loadOrCreateSigningKey`, `SIGNING_KEY_FILE`, plus the re-exports
 * of every submodule.
 */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { SelfImpulseError } from '@shared/sovereign'
import { zIsoDate } from '../sovereign-support/contracts'
import { AtomicJsonFile } from '../sovereign-support'
import { BUNDLED_SKILLS } from './bundled'
import { canonicalManifestString, parseSkillMarkdown } from './manifest'
import { generateSkillKey, keyFingerprint, signManifest, verifyManifest } from './signing'
import type { SkillKeyPair } from './signing'
import { SkillRegistry } from './registry'
import { isSelfImpulseError } from '@shared/sovereign'

export * from './manifest'
export * from './signing'
export * from './registry'
export * from './bundled'

/** File name of the first-boot signing key document. */
export const SIGNING_KEY_FILE = 'signing-key.json'

/** The persisted first-boot signing key document. */
export interface SigningKeyDoc {
  /** PKCS#8 PEM of the signing half. Never leaves this machine. */
  privateKeyPem: string
  /** SPKI PEM of the verifying half. */
  publicKeyPem: string
  /** SHA-256 hex of the raw public key. */
  fingerprint: string
  /** When the key was generated (first boot). */
  createdAt: string
}

const zSigningKeyDoc = z.object({
  privateKeyPem: z.string().min(1),
  publicKeyPem: z.string().min(1),
  fingerprint: z.string().length(64),
  createdAt: zIsoDate
})

function validateSigningKeyDoc(raw: unknown): SigningKeyDoc {
  const parsed = zSigningKeyDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'signing key document failed validation')
  }
  return parsed.data
}

/**
 * Load the first-boot signing key from `storeDir`, generating and
 * persisting a fresh Ed25519 keypair when the document does not
 * exist. The returned pair always carries a fingerprint consistent
 * with its public half.
 */
export async function loadOrCreateSigningKey(storeDir: string): Promise<SkillKeyPair> {
  await mkdir(storeDir, { recursive: true })
  const file = new AtomicJsonFile<SigningKeyDoc>(
    join(storeDir, SIGNING_KEY_FILE),
    validateSigningKeyDoc,
    () => ({
      privateKeyPem: '',
      publicKeyPem: '',
      fingerprint: '',
      createdAt: ''
    })
  )
  const existing = await file.read()
  if (existing.privateKeyPem.length > 0 && existing.publicKeyPem.length > 0) {
    // Defensive: a tampered fingerprint would poison every later
    // verify — recompute and persist the truth.
    const truth = keyFingerprint(existing.publicKeyPem)
    if (truth !== existing.fingerprint) {
      await file.write({ ...existing, fingerprint: truth })
    }
    return {
      privateKeyPem: existing.privateKeyPem,
      publicKeyPem: existing.publicKeyPem,
      fingerprint: truth
    }
  }
  const generated = generateSkillKey()
  await file.write({
    privateKeyPem: generated.privateKeyPem,
    publicKeyPem: generated.publicKeyPem,
    fingerprint: generated.fingerprint,
    createdAt: new Date().toISOString()
  })
  return generated
}

/** The wired skills subsystem. */
export interface SkillsServices {
  /** The registry (one instance, initialized). */
  registry: SkillRegistry
  /** Public half of the first-boot signing key. */
  signingPublicKey: string
  /** Fingerprint of the first-boot signing key. */
  signingFingerprint: string
  /** Bundled skill names installed by this call (empty on later boots). */
  installed: string[]
}

/**
 * Wire the skills subsystem over `storeDir`:
 *
 * 1. load-or-generate the first-boot signing key;
 * 2. initialize the registry at `<storeDir>/skills`;
 * 3. install every bundled skill signed with that key — signed over
 *    the canonical manifest, verified at install, marked `verified`.
 *    Idempotent: a same name+version install throws CONFLICT inside
 *    the registry, which this bootstrap treats as already-installed;
 *    a version bump in the bundle upgrades the installed skill and
 *    keeps its id stable.
 */
export async function createSkillsServices(storeDir: string): Promise<SkillsServices> {
  const key = await loadOrCreateSigningKey(storeDir)
  const registry = new SkillRegistry({ dir: join(storeDir, 'skills') })
  await registry.initialize()

  const installed: string[] = []
  for (const skill of BUNDLED_SKILLS) {
    const parsed = parseSkillMarkdown(skill.markdown)
    const canonical = canonicalManifestString(parsed.fields)
    const signature = signManifest(canonical, key.privateKeyPem)
    // The signature we just produced must verify before it is used —
    // the round trip is cheap and the invariant is worth it.
    if (!verifyManifest(canonical, signature, key.publicKeyPem)) {
      throw new SelfImpulseError(
        'INTERNAL',
        `first-boot signing round trip failed for bundled skill ${skill.name}`
      )
    }
    try {
      await registry.install(skill.markdown, signature, key.publicKeyPem)
      installed.push(skill.name)
    } catch (e) {
      if (isSelfImpulseError(e) && e.code === 'CONFLICT') continue
      throw e
    }
  }

  return {
    registry,
    signingPublicKey: key.publicKeyPem,
    signingFingerprint: key.fingerprint,
    installed
  }
}
