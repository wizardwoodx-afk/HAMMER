import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VaultStore } from './vaultStore'

/* Round 20: transcripts are encrypted payloads in the vault's own DB —
   the turn text must not appear anywhere in the file at rest. */

const SECRET_TURN = 'TOPSECRET-TURN-98765-do-not-store-plain'

let dir: string
let store: VaultStore

function session(id = 'sess-live-1') {
  return {
    id,
    title: 'Secret plans',
    agentId: 'agent-1',
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T10:05:00.000Z',
    turns: [{ id: 't1', role: 'user', content: SECRET_TURN }]
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'si-vault-tx-'))
  store = new VaultStore(dir, randomBytes(32))
})

afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('vault transcripts', () => {
  it('round-trips a session through put/get/list', () => {
    store.putTranscript('personal', session())
    const got = store.getTranscript('personal', 'sess-live-1')
    expect(got?.title).toBe('Secret plans')
    expect((got?.turns as Array<{ content: string }>)[0].content).toBe(SECRET_TURN)
    expect(store.listTranscriptMeta('personal')).toEqual([
      expect.objectContaining({ id: 'sess-live-1', title: 'Secret plans', agentId: 'agent-1' })
    ])
    expect(store.countTranscripts('personal')).toBe(1)
  })

  it('keeps minds apart: the other vault cannot read it', () => {
    store.putTranscript('personal', session())
    expect(store.getTranscript('work', 'sess-live-1')).toBeNull()
    expect(store.listTranscriptMeta('work')).toEqual([])
  })

  it('updates in place and deletes by id', () => {
    store.putTranscript('personal', session())
    store.putTranscript('personal', { ...session(), title: 'Renamed' })
    expect(store.countTranscripts('personal')).toBe(1)
    expect(store.getTranscript('personal', 'sess-live-1')?.title).toBe('Renamed')
    expect(store.deleteTranscript('personal', 'sess-live-1')).toBe(true)
    expect(store.deleteTranscript('personal', 'sess-live-1')).toBe(false)
    expect(store.countTranscripts('personal')).toBe(0)
  })

  it('never writes the turn text to the database file in plain form', () => {
    store.putTranscript('personal', session())
    store.flush()
    const dbPath = join(dir, 'vault.db')
    expect(existsSync(dbPath)).toBe(true)
    const bytes = readFileSync(dbPath)
    expect(bytes.includes(Buffer.from(SECRET_TURN))).toBe(false)
  })
})
