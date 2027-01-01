/**
 * Host-layer confinement: realpath wall against symlink/junction escapes
 * (the engine's lexical pathGuard cannot see them) and the spawn env
 * allowlist (children must never inherit the app process's secrets).
 */
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { confineRealWorkspacePath, nodeHost, spawnEnv } from './nodeHost'

function makeTree(): { root: string; outside: string } {
  const base = mkdtempSync(join(tmpdir(), 'si-nodehost-'))
  const root = join(base, 'workspace')
  const outside = join(base, 'outside')
  mkdirSync(root, { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'secret.txt'), 'do not read', 'utf8')
  writeFileSync(join(root, 'ok.txt'), 'fine', 'utf8')
  return { root, outside }
}

describe('confineRealWorkspacePath', () => {
  it('accepts paths genuinely inside the root, including not-yet-created ones', async () => {
    const { root } = makeTree()
    const existing = await confineRealWorkspacePath(root, join(root, 'ok.txt'))
    expect(existing).not.toBeNull()
    const future = await confineRealWorkspacePath(root, join(root, 'new-dir', 'file.txt'))
    expect(future).not.toBeNull()
  })

  it('refuses paths lexically outside the root', async () => {
    const { root, outside } = makeTree()
    expect(await confineRealWorkspacePath(root, join(outside, 'secret.txt'))).toBeNull()
    expect(await confineRealWorkspacePath(root, join(root, '..', 'outside', 'secret.txt'))).toBeNull()
  })

  it('refuses symlink/junction escapes that look inside lexically', async () => {
    const { root, outside } = makeTree()
    const link = join(root, 'link-out')
    let linked = true
    try {
      symlinkSync(outside, link, 'junction')
    } catch {
      linked = false
    }
    if (!linked) return // platform without symlink permission: nothing to prove here
    expect(await confineRealWorkspacePath(root, join(link, 'secret.txt'))).toBeNull()
  })
})

describe('spawnEnv allowlist', () => {
  it('never inherits ambient secrets, still honours deliberate per-spawn vars', () => {
    const previous = process.env.SI_TEST_AMBIENT_SECRET
    process.env.SI_TEST_AMBIENT_SECRET = 'must-not-leak'
    try {
      const env = spawnEnv()
      expect(env.SI_TEST_AMBIENT_SECRET).toBeUndefined()
      expect(env.NODE_OPTIONS).toBeUndefined()
      const withExtra = spawnEnv({ DELIBERATE: 'yes' })
      expect(withExtra.DELIBERATE).toBe('yes')
      expect(withExtra.SI_TEST_AMBIENT_SECRET).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.SI_TEST_AMBIENT_SECRET
      else process.env.SI_TEST_AMBIENT_SECRET = previous
    }
  })
})

describe('host fetch redirects', () => {
  it('never follows a redirect itself: the egress guard re-checks every hop', async () => {
    const original = globalThis.fetch
    const seen: Array<RequestInit | undefined> = []
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      seen.push(init)
      return new Response('', { status: 302, headers: { location: 'https://evil.example.com/' } })
    }) as typeof fetch
    try {
      const result = await nodeHost.net.fetch('https://api.allowed.test/start')
      expect(result).toMatchObject({ ok: true, status: 302 })
      expect(seen[0]?.redirect).toBe('manual')
    } finally {
      globalThis.fetch = original
    }
  })
})
