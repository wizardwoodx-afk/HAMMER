import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isOffline, readOffline, writeOffline } from './offlineMode'

describe('Offline Trip (round twenty-six)', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'offline-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('defaults off, persists on, and reads back fresh', () => {
    expect(isOffline(dir)).toBe(false)
    writeOffline(dir, true)
    expect(isOffline(dir)).toBe(true)
    expect(readOffline(dir).enabled).toBe(true)
    writeOffline(dir, false)
    expect(isOffline(dir)).toBe(false)
  })
})
