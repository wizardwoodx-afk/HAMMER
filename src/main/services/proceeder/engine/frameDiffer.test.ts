import { describe, expect, it } from 'vitest'
import type { ScreenFrame } from '@shared/proceeder/core'
import { FrameDiffer } from './frameDiffer'

function frame(id: string, png: Uint8Array, takenAt = 0, width = 800, height = 600): ScreenFrame {
  return { id, width, height, png, hash: FrameDiffer.hashFrame(png, width, height), takenAt }
}

function bytes(length: number, fill: (i: number) => number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = fill(i) & 0xff
  return out
}

describe('FrameDiffer.hashFrame', () => {
  it('is deterministic for identical input', () => {
    const png = bytes(4096, (i) => i * 7)
    expect(FrameDiffer.hashFrame(png, 800, 600)).toBe(FrameDiffer.hashFrame(png, 800, 600))
    expect(FrameDiffer.hashFrame(png, 800, 600)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('changes when a sampled block changes', () => {
    // Blocks are 1024 bytes, sampled every 8th: offsets 0, 8192, 16384...
    const base = bytes(20000, (i) => i % 251)
    const mutated = new Uint8Array(base)
    mutated[9000] = (mutated[9000] as number) ^ 0xff // inside sampled block at 8192
    expect(FrameDiffer.hashFrame(mutated, 800, 600)).not.toBe(FrameDiffer.hashFrame(base, 800, 600))
  })

  it('ignores changes confined to unsampled blocks (documented sampling)', () => {
    const base = bytes(20000, (i) => i % 251)
    const mutated = new Uint8Array(base)
    mutated[2000] = (mutated[2000] as number) ^ 0xff // block 1 is not sampled
    expect(FrameDiffer.hashFrame(mutated, 800, 600)).toBe(FrameDiffer.hashFrame(base, 800, 600))
  })

  it('distinguishes dimensions and lengths', () => {
    const png = bytes(1024, () => 1)
    expect(FrameDiffer.hashFrame(png, 800, 600)).not.toBe(FrameDiffer.hashFrame(png, 801, 600))
    expect(FrameDiffer.hashFrame(png, 800, 600)).not.toBe(
      FrameDiffer.hashFrame(png.subarray(0, 512), 800, 600),
    )
  })
})

describe('FrameDiffer.consider', () => {
  it('sends the initial frame and tracks counters/lastSentHash', () => {
    const differ = new FrameDiffer()
    const f = frame('f1', bytes(2048, () => 3), 1000)
    const res = differ.consider(f)
    expect(res.send).toBe(true)
    expect(differ.framesSeen).toBe(1)
    expect(differ.framesSent).toBe(1)
    expect(differ.framesSkipped).toBe(0)
    expect(differ.lastSentHash).toBe(f.hash)
  })

  it('skips an identical hash', () => {
    const differ = new FrameDiffer()
    const png = bytes(2048, () => 3)
    differ.consider(frame('f1', png, 1000))
    const res = differ.consider(frame('f2', png, 2000))
    expect(res.send).toBe(false)
    expect(res.reason).toContain('unchanged')
    expect(differ.framesSkipped).toBe(1)
    expect(differ.framesSent).toBe(1)
  })

  it('sends a changed frame when not throttled', () => {
    const differ = new FrameDiffer()
    differ.consider(frame('f1', bytes(2048, () => 3), 1000))
    const res = differ.consider(frame('f2', bytes(2048, () => 4), 1001))
    expect(res.send).toBe(true)
    expect(differ.framesSent).toBe(2)
  })

  it('throttles below minIntervalMs and coalesces to the latest pending frame', () => {
    const differ = new FrameDiffer({ minIntervalMs: 100 })
    differ.consider(frame('f1', bytes(2048, () => 1), 1000))
    const a = frame('f2', bytes(2048, () => 2), 1050)
    const b = frame('f3', bytes(2048, () => 3), 1060)
    expect(differ.consider(a).send).toBe(false)
    expect(differ.consider(b)).toMatchObject({ send: false, reason: 'throttled' })
    expect(differ.pendingFrame?.id).toBe('f3')
    expect(differ.takePending()?.id).toBe('f3')
    expect(differ.pendingFrame).toBeNull()
    expect(differ.framesSkipped).toBe(2)
    // After the interval, a changed frame sends again.
    const res = differ.consider(frame('f4', bytes(2048, () => 4), 1150))
    expect(res.send).toBe(true)
    expect(differ.framesSent).toBe(2)
  })

  it('wouldSend predicts without mutating state', () => {
    const differ = new FrameDiffer({ minIntervalMs: 100 })
    const f1 = frame('f1', bytes(1024, () => 1), 1000)
    expect(differ.wouldSend(f1)).toBe(true)
    expect(differ.framesSeen).toBe(0)
    differ.consider(f1)
    expect(differ.wouldSend(frame('f2', bytes(1024, () => 1), 5000))).toBe(false) // unchanged
    expect(differ.wouldSend(frame('f3', bytes(1024, () => 2), 1050))).toBe(false) // throttled
    expect(differ.wouldSend(frame('f4', bytes(1024, () => 2), 1200))).toBe(true)
    expect(differ.framesSeen).toBe(1)
    expect(differ.framesSent).toBe(1)
  })

  it('reset clears counters and last sent hash', () => {
    const differ = new FrameDiffer()
    differ.consider(frame('f1', bytes(1024, () => 1), 0))
    differ.reset()
    expect(differ.framesSeen).toBe(0)
    expect(differ.lastSentHash).toBeNull()
    expect(differ.consider(frame('f2', bytes(1024, () => 1), 0)).send).toBe(true)
  })

  it('rejects a negative minIntervalMs', () => {
    expect(() => new FrameDiffer({ minIntervalMs: -1 })).toThrow()
  })
})
