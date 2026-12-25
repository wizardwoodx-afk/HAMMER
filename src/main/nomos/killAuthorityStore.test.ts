import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { killAuthorityFileFor, readKillAuthority } from '../audit/killAuthority'
import { testAuditIdentityFromPassphrase } from '../audit/identity'
import { GovernanceGate } from './gate'
import { KillSwitch } from './kill'
import { useKillSwitchAnchorFile } from './killAnchor'
import { chainKillSwitchStore, RELEASE_AUTH_MAX_AGE_MS } from './killAuthorityStore'

function nonce(): string {
  return randomBytes(16).toString('hex')
}

function auth(by = 'local-user', at = new Date().toISOString()) {
  return { by, at, nonce: nonce() }
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'kill-authority-store-'))
  const anchor = join(dir, 'outside-profile', 'kill-switch.anchor.json')
  const restoreAnchor = useKillSwitchAnchorFile(anchor)
  const identity = testAuditIdentityFromPassphrase('kill-store-unit-test')
  const file = killAuthorityFileFor(dir)
  const legacyFile = join(dir, 'nomos', 'kill.json')
  const makeStore = () => chainKillSwitchStore({ file, identity, legacyFile })
  return {
    dir,
    anchor,
    identity,
    file,
    legacyFile,
    makeStore,
    cleanup(): void {
      restoreAnchor()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('the chain-backed kill switch store (F-00)', () => {
  /* (a) The attack this whole change exists to stop: delete every state file
   * in the portable profile after an engagement and boot as a "fresh install". */
  it('(a) stays engaged after all profile state files are deleted', () => {
    const f = fixture()
    try {
      const ks = new KillSwitch(f.makeStore())
      ks.engage('critical incident', 'local-user')
      expect(ks.engaged).toBe(true)
      expect(existsSync(f.file)).toBe(true)
      expect(existsSync(f.anchor)).toBe(true)

      /* Delete the entire audit directory (the signed chain) plus every legacy
       * profile copy. The external anchor, outside the profile, survives. */
      rmSync(join(f.dir, 'audit'), { recursive: true, force: true })
      rmSync(join(f.dir, 'nomos'), { recursive: true, force: true })
      expect(existsSync(f.anchor)).toBe(true)

      const rebooted = new KillSwitch(f.makeStore())
      expect(rebooted.engaged).toBe(true)
      expect(rebooted.getState().reason).toBe('critical incident')
    } finally {
      f.cleanup()
    }
  })

  /* (a') Even when the external anchor is gone too, a verified chain (or a
   * legacy engagement record) keeps the switch engaged. */
  it('(a) stays engaged when only the chain is deleted but a legacy record remains', () => {
    const f = fixture()
    try {
      /* Simulate an upgrade: a legacy engaged state, no chain, no anchor. */
      mkdirSync(join(f.dir, 'nomos'), { recursive: true })
      writeFileSync(f.legacyFile, JSON.stringify({
        engaged: true, reason: 'legacy incident', at: new Date().toISOString(), by: 'operator'
      }))
      const store = f.makeStore()
      const state = store.load()
      expect(state?.engaged).toBe(true)
      expect(state?.reason).toBe('legacy incident')
    } finally {
      f.cleanup()
    }
  })

  /* (b) The exception that keeps the product usable: no evidence anywhere. */
  it('(b) boots disengaged on a genuine fresh install', () => {
    const f = fixture()
    try {
      const store = f.makeStore()
      expect(store.load()).toBeNull()
      const ks = new KillSwitch(store)
      expect(ks.engaged).toBe(false)
    } finally {
      f.cleanup()
    }
  })

  /* (c) A bare file write cannot stand the switch down. */
  it('(c) refuses a release with no fresh authorization', () => {
    const f = fixture()
    try {
      const store = f.makeStore()
      const ks = new KillSwitch(store)
      ks.engage('critical incident', 'local-user')
      const chainBefore = readFileSync(f.file, 'utf8')

      expect(() => ks.release('local-user')).toThrow(/fresh authorization/)
      expect(ks.engaged).toBe(true)
      expect(readFileSync(f.file, 'utf8')).toBe(chainBefore)
      expect(existsSync(f.anchor)).toBe(true)
      expect(readKillAuthority(f.file, f.identity).state?.engaged).toBe(true)
    } finally {
      f.cleanup()
    }
  })

  it('(c) refuses a stale authorization and a replayed nonce', () => {
    const f = fixture()
    try {
      const store = f.makeStore()
      const ks = new KillSwitch(store)
      ks.engage('critical incident', 'local-user')

      const old = auth('local-user', new Date(Date.now() - RELEASE_AUTH_MAX_AGE_MS - 60_000).toISOString())
      expect(() => ks.release('local-user', old)).toThrow(/no longer fresh/)
      expect(ks.engaged).toBe(true)

      const fresh = auth('local-user')
      const released = ks.release('local-user', fresh)
      expect(released.engaged).toBe(false)

      /* Re-engage, then try to reuse the exact same authorization: the nonce
       * is already on the chain, so the release is refused. */
      ks.engage('second incident', 'local-user')
      expect(() => ks.release('local-user', fresh)).toThrow(/nonce was already used/)
      expect(ks.engaged).toBe(true)
    } finally {
      f.cleanup()
    }
  })

  /* (d) The legitimate path: the gate mints a fresh authorization and the
   * release is recorded as a signed chain event. */
  it('(d) accepts an authorized release and records it on the chain', () => {
    const f = fixture()
    try {
      const store = f.makeStore()
      const ks = new KillSwitch(store)
      ks.engage('critical incident', 'local-user')
      const authorization = auth('local-user')
      const released = ks.release('local-user', authorization)

      expect(released.engaged).toBe(false)
      expect(released.authorizedBy).toBe('local-user')
      expect(released.nonce).toBe(authorization.nonce)
      expect(existsSync(f.anchor)).toBe(false)

      const read = readKillAuthority(f.file, f.identity)
      expect(read.verified).toBe(true)
      expect(read.count).toBe(2)
      expect(read.state?.engaged).toBe(false)
      expect(read.state?.authorizedBy).toBe('local-user')
    } finally {
      f.cleanup()
    }
  })

  it('(d) lets the gate mint the authorization on releaseKill and survives a restart', () => {
    const f = fixture()
    try {
      const gate = new GovernanceGate({
        kill: new KillSwitch(f.makeStore()),
        allowUnprovenKillRelease: true
      })
      gate.engageKill('operator incident', 'local-user')
      expect(gate.killState().engaged).toBe(true)

      const released = gate.releaseKill('local-user')
      expect(released.engaged).toBe(false)
      expect(released.authorizedBy).toBe('local-user')
      expect(released.nonce).toMatch(/^[0-9a-f]{32}$/)

      /* A fresh process, same chain: the release is remembered. */
      const rebooted = new GovernanceGate({ kill: new KillSwitch(f.makeStore()) })
      expect(rebooted.killState().engaged).toBe(false)
      expect(rebooted.killState().nonce).toBe(released.nonce)
    } finally {
      f.cleanup()
    }
  })

  it('(d) refuses to release until a configured fresh re-auth proof succeeds', () => {
    const f = fixture()
    try {
      let authenticated = false
      const gate = new GovernanceGate({
        kill: new KillSwitch(f.makeStore()),
        killReleaseProof: () =>
          authenticated ? { by: 'local-user', at: new Date().toISOString() } : null
      })
      gate.engageKill('operator incident', 'local-user')

      expect(() => gate.authorizeKillRelease('local-user')).toThrow(/re-authentication/)
      expect(() => gate.releaseKill('local-user')).toThrow(/re-authentication/)
      expect(gate.killState().engaged).toBe(true)

      authenticated = true
      const released = gate.releaseKill('local-user')
      expect(released.engaged).toBe(false)
      expect(released.authorizedBy).toBe('local-user')
    } finally {
      f.cleanup()
    }
  })
})
