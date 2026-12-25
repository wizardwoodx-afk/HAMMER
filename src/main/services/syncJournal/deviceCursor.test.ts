/**
 * Device cursor contract: defaults, max-merge monotonicity, restart-safe send
 * counters, strict inbound seq acceptance (replay refusal), explicit reset,
 * sealed storage at rest, serialized concurrent mutations and corrupt-state
 * refusal.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { staticSyncJournalKeySource } from './crypto'
import { DeviceCursorStore } from './deviceCursor'

const KEY = new Uint8Array(32).fill(21)
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0)
const PEER = 'device-b'

function makeStore(rootDir?: string): { store: DeviceCursorStore; rootDir: string } {
  const dir = rootDir ?? mkdtempSync(join(tmpdir(), 'si-device-cursor-'))
  let now = T0
  const store = new DeviceCursorStore({
    rootDir: dir,
    keySource: staticSyncJournalKeySource(KEY),
    clock: () => now++
  })
  return { store, rootDir: dir }
}

describe('device cursors', () => {
  it('starts every peer at zero', async () => {
    const { store } = makeStore()
    expect(await store.get(PEER)).toEqual({
      deviceId: PEER,
      recv: {},
      ack: {},
      sendSeq: 0,
      peerSeq: 0,
      updatedAt: 0
    })
  })

  it('max-merges receive and ack cursors and never regresses', async () => {
    const { store } = makeStore()
    await store.mergeRecv(PEER, { skills: 2, threads: 1 })
    await store.mergeRecv(PEER, { skills: 1, memory: 4 })
    await store.mergeAck(PEER, { skills: 5 })
    await store.mergeAck(PEER, { skills: 3 })
    const cursors = await store.get(PEER)
    expect(cursors.recv).toEqual({ skills: 2, threads: 1, memory: 4 })
    expect(cursors.ack).toEqual({ skills: 5 })
  })

  it('persists the send counter across instances: a reserve is never reused', async () => {
    const { store, rootDir } = makeStore()
    expect(await store.nextSendSeq(PEER)).toBe(1)
    expect(await store.nextSendSeq(PEER)).toBe(2)
    const reborn = new DeviceCursorStore({ rootDir, keySource: staticSyncJournalKeySource(KEY) })
    expect(await reborn.nextSendSeq(PEER)).toBe(3)
  })

  it('accepts inbound seqs strictly upward and refuses replays', async () => {
    const { store } = makeStore()
    expect(await store.acceptPeerSeq(PEER, 1)).toBe(1)
    expect(await store.acceptPeerSeq(PEER, 3)).toBe(3)
    await expect(store.acceptPeerSeq(PEER, 3)).rejects.toMatchObject({ code: 'syncJournal/replay' })
    await expect(store.acceptPeerSeq(PEER, 2)).rejects.toMatchObject({ code: 'syncJournal/replay' })
    await expect(store.acceptPeerSeq(PEER, 0)).rejects.toMatchObject({ code: 'syncJournal/invalid-entry' })
    expect((await store.get(PEER)).peerSeq).toBe(3)
  })

  it('serializes concurrent mutations so no update is lost', async () => {
    const { store } = makeStore()
    await Promise.all([store.mergeRecv(PEER, { skills: 1 }), store.mergeRecv(PEER, { threads: 2 }), store.nextSendSeq(PEER)])
    const cursors = await store.get(PEER)
    expect(cursors.recv).toEqual({ skills: 1, threads: 2 })
    expect(cursors.sendSeq).toBe(1)
  })

  it('keeps cursors sealed at rest', async () => {
    const { store, rootDir } = makeStore()
    await store.mergeRecv(PEER, { skills: 9 })
    const text = readFileSync(join(rootDir, 'sync-journal', 'device-cursors.json'), 'utf8')
    expect(text).not.toContain(PEER)
    expect(text).not.toContain('skills')
  })

  it('resets one peer only on request', async () => {
    const { store } = makeStore()
    await store.mergeRecv(PEER, { skills: 4 })
    expect(await store.reset(PEER)).toBe(true)
    expect(await store.reset(PEER)).toBe(false)
    expect((await store.get(PEER)).recv).toEqual({})
  })

  it('refuses a corrupt cursor document and leaves it untouched', async () => {
    const { store, rootDir } = makeStore()
    await store.mergeRecv(PEER, { skills: 1 })
    const path = join(rootDir, 'sync-journal', 'device-cursors.json')
    writeFileSync(path, '{"v":1,"devices":{"device-b":{"deviceId":"device-b"}}}')
    const broken = new DeviceCursorStore({ rootDir, keySource: staticSyncJournalKeySource(KEY) })
    await expect(broken.get(PEER)).rejects.toMatchObject({ code: 'syncJournal/sealed-store-corrupt' })
    expect(readFileSync(path, 'utf8')).toBe('{"v":1,"devices":{"device-b":{"deviceId":"device-b"}}}')
    expect(store.path.endsWith('device-cursors.json')).toBe(true)
  })
})
