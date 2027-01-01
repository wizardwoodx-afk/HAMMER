import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { VaultStore } from './vaultStore'

describe('VaultStore schema versioning', () => {
  it('sets PRAGMA user_version = 2 on first open and reopens cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-vault-test-'))
    try {
      const key = randomBytes(32)
      const first = new VaultStore(dir, key)
      first.setKv('hello', { ok: true })
      first.close()

      const raw = new DatabaseSync(join(dir, 'vault.db'))
      const row = raw.prepare('PRAGMA user_version').get() as { user_version: number }
      raw.close()
      expect(row.user_version).toBe(2)

      const second = new VaultStore(dir, key)
      expect(second.getKv<{ ok: boolean }>('hello')).toEqual({ ok: true })
      second.close()
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      } catch {
        // Windows SQLite WAL handle may release asynchronously
      }
    }
  })
})
