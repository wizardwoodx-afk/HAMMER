import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  appendKillAuthority,
  killAuthorityFileFor,
  readKillAuthority,
  type KillAuthorityEventData
} from './killAuthority'
import { testAuditIdentityFromPassphrase } from './identity'

const IDENTITY = testAuditIdentityFromPassphrase('kill-authority-unit-test')
const OTHER = testAuditIdentityFromPassphrase('a different machine')

function nonce(): string {
  return randomBytes(16).toString('hex')
}

function root(): string {
  return mkdtempSync(join(tmpdir(), 'kill-authority-chain-'))
}

function engage(by = 'local-user', reason = 'incident'): KillAuthorityEventData {
  return { action: 'kill.engaged', by, reason, nonce: nonce() }
}

function release(by = 'local-user'): KillAuthorityEventData {
  return {
    action: 'kill.released',
    by,
    reason: null,
    authorizedBy: by,
    nonce: nonce()
  }
}

describe('the signed kill authority chain', () => {
  it('boots with no state on a genuine fresh install', () => {
    const dir = root()
    try {
      const file = killAuthorityFileFor(dir)
      const read = readKillAuthority(file, IDENTITY)
      expect(read.state).toBeNull()
      expect(read.verified).toBe(true)
      expect(read.everEngaged).toBe(false)
      expect(read.count).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('records an engagement, then an authorized release, and verifies the whole chain', () => {
    const dir = root()
    try {
      const file = killAuthorityFileFor(dir)
      appendKillAuthority(file, IDENTITY, '2026-11-17T00:00:00.000Z', engage())
      let read = readKillAuthority(file, IDENTITY)
      expect(read.verified).toBe(true)
      expect(read.state?.engaged).toBe(true)
      expect(read.state?.reason).toBe('incident')
      expect(read.everEngaged).toBe(true)

      appendKillAuthority(file, IDENTITY, '2026-11-17T00:05:00.000Z', release())
      read = readKillAuthority(file, IDENTITY)
      expect(read.verified).toBe(true)
      expect(read.count).toBe(2)
      expect(read.state?.engaged).toBe(false)
      expect(read.state?.authorizedBy).toBe('local-user')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('chains each line to the previous hash with the zero hash as its root', () => {
    const dir = root()
    try {
      const file = killAuthorityFileFor(dir)
      appendKillAuthority(file, IDENTITY, '2026-11-17T00:00:00.000Z', engage())
      const first = JSON.parse(readFileSync(file, 'utf8').trim())
      expect(first.prev).toBe('0'.repeat(64))
      expect(first.sig).toMatch(/^[0-9a-f]{128}$/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails CLOSED when a line is edited, deleted, or verified under another key', () => {
    const dir = root()
    try {
      const file = killAuthorityFileFor(dir)
      appendKillAuthority(file, IDENTITY, '2026-11-17T00:00:00.000Z', engage())
      appendKillAuthority(file, IDENTITY, '2026-11-17T00:05:00.000Z', release())

      /* A verified chain ends disengaged (the signed release). */
      expect(readKillAuthority(file, IDENTITY).state?.engaged).toBe(false)

      /* 1. Editing a signed line: the release line is rewritten. */
      const original = readFileSync(file, 'utf8')
      const lines = original.trim().split('\n')
      const tampered = JSON.parse(lines[1]) as Record<string, unknown>
      const tamperedEntry = tampered.entry as Record<string, unknown>
      tamperedEntry.data = {
        ...(tamperedEntry.data as Record<string, unknown>),
        authorizedBy: 'attacker'
      }
      lines[1] = JSON.stringify(tampered)
      writeFileSync(file, `${lines.join('\n')}\n`)
      const edited = readKillAuthority(file, IDENTITY)
      expect(edited.verified).toBe(false)
      expect(edited.state?.engaged).toBe(true)
      expect(edited.reason).toMatch(/verification|modified|signature/i)

      /* 2. Deleting a line: restore, then drop the engagement line. */
      writeFileSync(file, original)
      writeFileSync(file, `${lines[0]}\n`) // only the first (engagement) line remains
      const deleted = readKillAuthority(file, IDENTITY)
      expect(deleted.verified).toBe(true)
      expect(deleted.state?.engaged).toBe(true) // last surviving event is the engagement
      expect(deleted.everEngaged).toBe(true)

      /* 3. A chain signed under a different key cannot be trusted. */
      writeFileSync(file, original)
      const wrongKey = readKillAuthority(file, OTHER)
      expect(wrongKey.verified).toBe(false)
      expect(wrongKey.state?.engaged).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to append a transition on top of a contradicted chain', () => {
    const dir = root()
    try {
      const file = killAuthorityFileFor(dir)
      appendKillAuthority(file, IDENTITY, '2026-11-17T00:00:00.000Z', engage())
      const text = readFileSync(file, 'utf8').trim()
      const broken = JSON.parse(text) as Record<string, unknown>
      const brokenEntry = broken.entry as Record<string, unknown>
      brokenEntry.data = {
        ...(brokenEntry.data as Record<string, unknown>),
        reason: 'forged'
      }
      writeFileSync(file, `${JSON.stringify(broken)}\n`)
      expect(() =>
        appendKillAuthority(file, IDENTITY, '2026-11-17T00:10:00.000Z', release())
      ).toThrow(/Refusing to record/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
