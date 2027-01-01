/**
 * Protocol framing tests: big-endian codecs, the strict frame codec,
 * streaming decode at an offset, payload splitting and bounded reassembly.
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import {
  DEFAULT_MAX_FRAME_BYTES,
  FrameFlag,
  FrameKind,
  MIN_MAX_FRAME_BYTES,
  PartAssembler,
  decodeFrame,
  decodeFrameSequence,
  decodePart,
  encodeFrame,
  encodePart,
  frameKindLabel,
  frameLengthAt,
  maxFramePayload,
  splitPayload,
  tryDecodeFrameAt
} from './frame'
import {
  WireReader,
  lp16,
  readU16be,
  readU32be,
  readU64be,
  u16be,
  u32be,
  u64be,
  u8
} from './wire'

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as { code: string }).code).toBe(code)
}

describe('big-endian wire codecs', () => {
  it('round-trips u8/u16/u32/u64', () => {
    expect([...u8(0xab)]).toEqual([0xab])
    expect([...u16be(0x1234)]).toEqual([0x12, 0x34])
    expect([...u32be(0x89abcdef)]).toEqual([0x89, 0xab, 0xcd, 0xef])
    expect([...u64be(0x0102030405060708n)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(readU16be(u16be(0xbeef), 0)).toBe(0xbeef)
    expect(readU32be(u32be(0xdeadbeef), 0)).toBe(0xdeadbeef)
    expect(readU64be(u64be(0xffffffffffffffffn), 0)).toBe(0xffffffffffffffffn)
  })

  it('rejects out-of-range values', () => {
    expectCode(() => u8(256), 'INVALID_INPUT')
    expectCode(() => u16be(-1), 'INVALID_INPUT')
    expectCode(() => u32be(2 ** 32), 'INVALID_INPUT')
    expectCode(() => u64be(-1n), 'INVALID_INPUT')
    expectCode(() => u64be(2n ** 64n), 'INVALID_INPUT')
  })

  it('length-prefixes fields and refuses oversized fields', () => {
    expect([...lp16(Uint8Array.of(9, 8))]).toEqual([0, 2, 9, 8])
    expectCode(() => lp16(new Uint8Array(0x10000)), 'INVALID_INPUT')
  })

  it('bounds-checks direct readers', () => {
    expectCode(() => readU16be(Uint8Array.of(1), 0), 'CIPHERCORE_FRAMING')
    expectCode(() => readU32be(new Uint8Array(3), 0), 'CIPHERCORE_FRAMING')
    expectCode(() => readU64be(new Uint8Array(7), 0), 'CIPHERCORE_FRAMING')
  })
})

describe('WireReader', () => {
  it('reads sequentially and reports position/remaining', () => {
    const reader = new WireReader(lp16(Uint8Array.of(1, 2, 3)))
    expect(reader.position).toBe(0)
    expect(reader.remaining()).toBe(5)
    expect(reader.u16('length')).toBe(3)
    expect([...reader.bytes(2, 'first two')]).toEqual([1, 2])
    expect([...reader.takeRest()]).toEqual([3])
    expect(reader.remaining()).toBe(0)
    reader.expectEnd('record')
  })

  it('refuses truncation and trailing bytes with typed errors', () => {
    const reader = new WireReader(Uint8Array.of(0, 4, 1))
    expectCode(() => reader.bytes(4, 'field'), 'CIPHERCORE_FRAMING')
    const trailing = new WireReader(Uint8Array.of(1, 2))
    trailing.u8()
    expectCode(() => trailing.expectEnd('record'), 'CIPHERCORE_FRAMING')
  })
})

describe('frame codec', () => {
  it('round-trips every frame kind with flags preserved', () => {
    for (const kind of Object.values(FrameKind)) {
      const payload = Uint8Array.of(1, 2, 3, kind)
      const frame = encodeFrame(kind, payload, { flags: FrameFlag.urgent })
      const decoded = decodeFrame(frame)
      expect(decoded.kind).toBe(kind)
      expect(decoded.flags).toBe(FrameFlag.urgent)
      expect([...decoded.payload]).toEqual([...payload])
      expect(decoded.totalLength).toBe(frame.length)
      expect(frameKindLabel(kind)).not.toMatch(/unknown/)
    }
  })

  it('rejects unknown kinds and flag bits on both paths', () => {
    expectCode(() => encodeFrame(99, new Uint8Array(0)), 'INVALID_INPUT')
    expectCode(() => encodeFrame(FrameKind.data, new Uint8Array(0), { flags: 0b1000_0000 }), 'INVALID_INPUT')
    const bad = new Uint8Array([99, 0, 0, 0, 0, 0])
    expectCode(() => decodeFrame(bad), 'CIPHERCORE_FRAMING')
    const badFlag = new Uint8Array([FrameKind.data, 0x80, 0, 0, 0, 0])
    expectCode(() => decodeFrame(badFlag), 'CIPHERCORE_FRAMING')
  })

  it('treats the compression flag as reserved on both paths', () => {
    expectCode(
      () => encodeFrame(FrameKind.data, new Uint8Array(0), { flags: FrameFlag.compressed }),
      'INVALID_INPUT'
    )
    const compressed = new Uint8Array([FrameKind.data, FrameFlag.compressed, 0, 0, 0, 0])
    expectCode(() => decodeFrame(compressed), 'CIPHERCORE_FRAMING')
  })

  it('enforces the frame-size policy', () => {
    expectCode(() => maxFramePayload(MIN_MAX_FRAME_BYTES - 1), 'INVALID_INPUT')
    expectCode(() => encodeFrame(FrameKind.data, new Uint8Array(35), { maxFrameBytes: 40 }), 'CIPHERCORE_FRAMING')
    // a hostile declared length is rejected before any allocation is trusted
    const hostile = new Uint8Array([FrameKind.data, 0, 0xff, 0xff, 0xff, 0xff])
    expectCode(() => decodeFrame(hostile), 'CIPHERCORE_FRAMING')
    expect(maxFramePayload(DEFAULT_MAX_FRAME_BYTES)).toBe(DEFAULT_MAX_FRAME_BYTES - 6)
  })

  it('distinguishes truncated frames from hostile ones', () => {
    expectCode(() => decodeFrame(Uint8Array.of(1, 0)), 'CIPHERCORE_FRAMING')
    expectCode(() => decodeFrame(Uint8Array.of(FrameKind.data, 0, 0, 0, 0, 4, 1, 2)), 'CIPHERCORE_FRAMING')
    expectCode(() => decodeFrame(encodeFrame(FrameKind.data, Uint8Array.of(1, 2)).subarray(0, 7)), 'CIPHERCORE_FRAMING')
    const trailing = new Uint8Array([...encodeFrame(FrameKind.data, Uint8Array.of(1)), 0])
    expectCode(() => decodeFrame(trailing), 'CIPHERCORE_FRAMING')
  })

  it('decodes a stream frame by frame and stops at the end', () => {
    const a = encodeFrame(FrameKind.data, Uint8Array.of(1))
    const b = encodeFrame(FrameKind.heartbeat, Uint8Array.of(2, 3))
    const stream = new Uint8Array([...a, ...b])
    const first = tryDecodeFrameAt(stream, 0)
    expect(first?.frame.kind).toBe(FrameKind.data)
    const second = tryDecodeFrameAt(stream, first!.nextOffset)
    expect(second?.frame.kind).toBe(FrameKind.heartbeat)
    expect(tryDecodeFrameAt(stream, second!.nextOffset)).toBeNull()
    expect(decodeFrameSequence(stream).map((f) => f.kind)).toEqual([FrameKind.data, FrameKind.heartbeat])
    expect(frameLengthAt(stream, 0)).toBe(a.length)
    expect(frameLengthAt(stream, stream.length - 2)).toBeNull()
  })

  it('refuses a mid-frame tail at an offset', () => {
    const frame = encodeFrame(FrameKind.data, new Uint8Array(10))
    expectCode(() => tryDecodeFrameAt(frame.subarray(0, frame.length - 1), 0), 'CIPHERCORE_FRAMING')
    expectCode(() => tryDecodeFrameAt(frame, -1), 'INVALID_INPUT')
  })
})

describe('payload splitting', () => {
  it('returns the original view when it already fits', () => {
    const payload = Uint8Array.of(1, 2, 3)
    const parts = splitPayload(payload, 10)
    expect(parts).toHaveLength(1)
    expect(parts[0]).toBe(payload)
  })

  it('splits at exact boundaries and reassembles losslessly', () => {
    const payload = Uint8Array.from({ length: 10 }, (_, i) => i)
    const parts = splitPayload(payload, 4)
    expect(parts.map((p) => p.length)).toEqual([4, 4, 2])
    expect([...new Uint8Array(parts.flatMap((p) => [...p]))]).toEqual([...payload])
  })

  it('rejects a non-positive chunk size', () => {
    expectCode(() => splitPayload(Uint8Array.of(1), 0), 'INVALID_INPUT')
  })
})

describe('message parts', () => {
  it('round-trips a part header and chunk', () => {
    const encoded = encodePart({ messageId: 7, index: 1, count: 3 }, Uint8Array.of(9, 9))
    const decoded = decodePart(encoded)
    expect(decoded.header).toEqual({ messageId: 7, index: 1, count: 3 })
    expect([...decoded.chunk]).toEqual([9, 9])
  })

  it('rejects malformed headers', () => {
    expectCode(() => encodePart({ messageId: 0, index: 2, count: 2 }, new Uint8Array(0)), 'INVALID_INPUT')
    expectCode(() => encodePart({ messageId: 0, index: 0, count: 0 }, new Uint8Array(0)), 'INVALID_INPUT')
    expectCode(() => decodePart(Uint8Array.of(0, 0)), 'CIPHERCORE_FRAMING')
    // count = 1, index = 1 -> out of range
    expectCode(() => decodePart(Uint8Array.of(0, 0, 0, 1, 0, 1, 0, 1)), 'CIPHERCORE_FRAMING')
  })
})

describe('PartAssembler', () => {
  it('reassembles out-of-order parts and reports progress', () => {
    const assembler = new PartAssembler(4)
    expect(assembler.push({ messageId: 1, index: 0, count: 3 }, Uint8Array.of(1))).toBeNull()
    expect(assembler.push({ messageId: 1, index: 2, count: 3 }, Uint8Array.of(3))).toBeNull()
    expect(assembler.pendingCount()).toBe(1)
    const done = assembler.push({ messageId: 1, index: 1, count: 3 }, Uint8Array.of(2))
    expect([...done!]).toEqual([1, 2, 3])
    expect(assembler.pendingCount()).toBe(0)
  })

  it('fast-paths single-part messages', () => {
    const assembler = new PartAssembler()
    const chunk = Uint8Array.of(5)
    expect(assembler.push({ messageId: 2, index: 0, count: 1 }, chunk)).toBe(chunk)
    expect(assembler.pendingCount()).toBe(0)
  })

  it('ignores duplicate parts idempotently', () => {
    const assembler = new PartAssembler()
    assembler.push({ messageId: 3, index: 0, count: 2 }, Uint8Array.of(1))
    assembler.push({ messageId: 3, index: 0, count: 2 }, Uint8Array.of(1))
    const done = assembler.push({ messageId: 3, index: 1, count: 2 }, Uint8Array.of(2))
    expect([...done!]).toEqual([1, 2])
  })

  it('refuses a part-count change mid-message', () => {
    const assembler = new PartAssembler()
    assembler.push({ messageId: 4, index: 0, count: 2 }, Uint8Array.of(1))
    expectCode(() => assembler.push({ messageId: 4, index: 1, count: 3 }, Uint8Array.of(2)), 'CIPHERCORE_FRAMING')
  })

  it('evicts the oldest message at the pending bound', () => {
    const assembler = new PartAssembler(2)
    assembler.push({ messageId: 1, index: 0, count: 2 }, Uint8Array.of(1))
    assembler.push({ messageId: 2, index: 0, count: 2 }, Uint8Array.of(1))
    assembler.push({ messageId: 3, index: 0, count: 2 }, Uint8Array.of(1))
    expect(assembler.pendingCount()).toBe(2)
    expect(assembler.evictions()).toBe(1)
  })

  it('bounds total buffered bytes and refuses an oversized single part', () => {
    const assembler = new PartAssembler(8, 10)
    assembler.push({ messageId: 1, index: 0, count: 2 }, new Uint8Array(8))
    expect(assembler.bufferedBytes()).toBe(8)
    assembler.push({ messageId: 2, index: 0, count: 2 }, new Uint8Array(8))
    // message 1 was evicted to make room
    expect(assembler.bufferedBytes()).toBe(8)
    expect(assembler.evictions()).toBe(1)
    expectCode(() => assembler.push({ messageId: 3, index: 0, count: 2 }, new Uint8Array(11)), 'CIPHERCORE_FRAMING')
  })

  it('refuses to grow a single message past the byte bound', () => {
    const assembler = new PartAssembler(4, 10)
    assembler.push({ messageId: 9, index: 0, count: 3 }, new Uint8Array(8))
    // nothing else can be evicted, so the second part is refused
    expectCode(() => assembler.push({ messageId: 9, index: 1, count: 3 }, new Uint8Array(8)), 'CIPHERCORE_FRAMING')
    expect(assembler.bufferedBytes()).toBe(8)
  })
})

