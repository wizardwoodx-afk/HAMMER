/**
 * SelfImpulse — behavioral tests for the D-Bus wire client (`@main/a11y/dbus`).
 *
 * The D-Bus protocol is byte-exact, so these tests are byte-exact: every
 * marshalling case is asserted against a hand-computed little-endian (or
 * big-endian) byte vector derived from the specification's alignment rules —
 * 1/2/4/8 byte basic alignments, 4-byte array length fields that count
 * element bytes from the aligned element start, 8-byte struct/variant/dict
 * alignment including the padding between a header-field code byte and its
 * variant, and the 16-byte fixed message header.
 *
 * The transport layer is exercised over the real `LoopbackTransport` pair:
 * the SASL EXTERNAL handshake bytes, the `Hello` round trip, method calls,
 * error returns, signal dispatch and hosted method handlers all run through
 * the same code a unix socket would.
 */

import { describe, expect, it } from 'vitest'
import {
  DBUS_FIELD_UNIX_FDS,
  DBUS_MAX_TYPE_DEPTH,
  DBUS_SASL_INITIAL_BYTE,
  DbusConnection,
  DbusMessageReader,
  DbusReader,
  DbusWriter,
  LoopbackTransport,
  SaslExternalClient,
  createLoopbackPair,
  dbusMessageWireSize,
  dbusTypeAlignment,
  dbusTypeToSignature,
  dbusUidHex,
  demarshalMessage,
  demarshalValue,
  marshalMessage,
  marshalValue,
  marshalValues,
  parseDbusAddresses,
  parseDbusSignature
} from './dbus'
import type { DbusMessage, DbusTransport } from './dbus'

/** Compare a buffer against an expected byte list with readable diffs. */
function expectBytes(buf: Uint8Array, expected: number[]): void {
  expect(Array.from(buf)).toEqual(expected)
}

// ---------------------------------------------------------------------------
// Signature parser
// ---------------------------------------------------------------------------

describe('parseDbusSignature', () => {
  it('parses every basic type code as one complete type', () => {
    const codes = ['y', 'b', 'n', 'q', 'i', 'u', 'x', 't', 'd', 's', 'o', 'g', 'h']
    const types = parseDbusSignature(codes.join(''))
    expect(types).toHaveLength(13)
    for (let i = 0; i < codes.length; i++) {
      expect(types[i]).toEqual({ kind: 'basic', code: codes[i] })
    }
  })

  it('encodes the specification alignment for every basic code', () => {
    // y:1, b:4, n:2, q:2, i:4, u:4, x:8, t:8, d:8, s:4, o:4, g:1, h:4
    const alignments: Readonly<Record<string, number>> = {
      y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, h: 4
    }
    for (const [code, alignment] of Object.entries(alignments)) {
      const [type] = parseDbusSignature(code)
      expect(dbusTypeAlignment(type)).toBe(alignment)
    }
  })

  it('aligns arrays to 4 and structs, dict entries and variants to 8', () => {
    const [array] = parseDbusSignature('ai')
    const [struct] = parseDbusSignature('(is)')
    const [dict] = parseDbusSignature('{sv}')
    const [variant] = parseDbusSignature('v')
    expect(dbusTypeAlignment(array)).toBe(4)
    expect(dbusTypeAlignment(struct)).toBe(8)
    expect(dbusTypeAlignment(dict)).toBe(8)
    expect(dbusTypeAlignment(variant)).toBe(8)
    // An array of structs is still aligned like its length field.
    const [arrayOfStructs] = parseDbusSignature('a(is)')
    expect(dbusTypeAlignment(arrayOfStructs)).toBe(4)
  })

  it('parses nested containers: a(is), a{sv}, av, (a{sv}) and (ii)(ss)', () => {
    const [aIS] = parseDbusSignature('a(is)')
    expect(aIS).toEqual({
      kind: 'array',
      element: { kind: 'struct', fields: [{ kind: 'basic', code: 'i' }, { kind: 'basic', code: 's' }] }
    })
    const [aSV] = parseDbusSignature('a{sv}')
    expect(aSV).toEqual({
      kind: 'array',
      element: {
        kind: 'dictentry',
        key: { kind: 'basic', code: 's' },
        value: { kind: 'variant' }
      }
    })
    // A signature is a sequence of complete types.
    const two = parseDbusSignature('(ii)(ss)')
    expect(two).toHaveLength(2)
    const [av] = parseDbusSignature('av')
    expect(av).toEqual({ kind: 'array', element: { kind: 'variant' } })
    const [structOfDict] = parseDbusSignature('(a{sv}u)')
    expect(structOfDict).toEqual({
      kind: 'struct',
      fields: [
        { kind: 'array', element: { kind: 'dictentry', key: { kind: 'basic', code: 's' }, value: { kind: 'variant' } } },
        { kind: 'basic', code: 'u' }
      ]
    })
  })

  it('round-trips every parsed type through dbusTypeToSignature', () => {
    for (const sig of [
      'y',
      'b',
      'ii',
      'ai',
      'a(ii)',
      'a(is)',
      '(is)',
      '{sv}',
      'a{sv}',
      'v',
      'av',
      '(a{sv}u)',
      'a(a{sv})',
      'aia{sv}v',
      '(yyyyu)',
      'a{s(a(is))}'
    ]) {
      const types = parseDbusSignature(sig)
      expect(types.map(dbusTypeToSignature).join('')).toBe(sig)
    }
  })

  it('caches parsed signatures (same array identity for repeat input)', () => {
    const first = parseDbusSignature('a(is)')
    const second = parseDbusSignature('a(is)')
    expect(second).toBe(first)
  })

  it('rejects unknown type codes', () => {
    for (const bad of ['z', '(is)z', ')', '(', '{', 'a{', 'p']) {
      expect(() => parseDbusSignature(bad)).toThrowError(
        /unknown dbus type code|ended mid-type|unterminated|exactly two|basic type/
      )
    }
    // 'aiq' is three complete types (array of int32 + uint16), not an error.
    expect(parseDbusSignature('aiq')).toHaveLength(2)
  })

  it('rejects an array without an element type', () => {
    expect(() => parseDbusSignature('a')).toThrowError(/ended mid-type/)
  })

  it('rejects unterminated and empty structs', () => {
    expect(() => parseDbusSignature('(is')).toThrowError(/unterminated struct/)
    expect(() => parseDbusSignature('(')).toThrowError(/unterminated struct/)
    expect(() => parseDbusSignature('()')).toThrowError(/at least one field/)
  })

  it('rejects dict entries that are not exactly basic key + one value', () => {
    expect(() => parseDbusSignature('{s')).toThrowError(/exactly two types|ended mid-type/)
    expect(() => parseDbusSignature('{s}')).toThrowError(/unknown dbus type code|exactly two types/)
    // '{v}': the key parses as a variant, then the value parse hits '}' first.
    expect(() => parseDbusSignature('{v}')).toThrowError(/unknown dbus type code/)
    // '{(ii)s}': both types parse, then the key check rejects the struct key.
    expect(() => parseDbusSignature('{(ii)s}')).toThrowError(/key must be a basic type/)
    expect(() => parseDbusSignature('{ssv}')).toThrowError(/exactly two types/)
    expect(() => parseDbusSignature('{(ii)s}')).toThrowError(/key must be a basic type/)
    // A basic 'g' key with a variant value is a legal dict entry.
    expect(() => parseDbusSignature('{gv}')).not.toThrow()
  })

  it('enforces the maximum nesting depth', () => {
    const deepButOk = 'a'.repeat(DBUS_MAX_TYPE_DEPTH) + 'i'
    expect(() => parseDbusSignature(deepButOk)).not.toThrow()
    const tooDeep = 'a'.repeat(DBUS_MAX_TYPE_DEPTH + 1) + 'i'
    expect(() => parseDbusSignature(tooDeep)).toThrowError(/nests too deep/)
  })

  it('rejects signatures over 255 bytes', () => {
    expect(() => parseDbusSignature('y'.repeat(256))).toThrowError(/exceeds 255/)
    expect(() => parseDbusSignature('y'.repeat(255))).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// Identifier validation
// ---------------------------------------------------------------------------

describe('object path / bus name / interface validation', () => {
  it('accepts the root and well-formed paths only', () => {
    // assertDbusObjectPath is exercised through marshalValue below; here via
    // the public writers. Valid: '/', '/a', '/A_9', '/org/freedesktop/DBus'.
    expect(() => marshalValue('o', '/', 'l')).not.toThrow()
    expect(() => marshalValue('o', '/a', 'l')).not.toThrow()
    expect(() => marshalValue('o', '/A_9/b', 'l')).not.toThrow()
    expect(() => marshalValue('o', '/org/freedesktop/DBus', 'l')).not.toThrow()
  })

  it('rejects malformed object paths at marshal time', () => {
    for (const bad of ['', 'a', '/a/', '/a//b', '/a-/b', '/a.b', 'a/b', '/a b']) {
      expect(() => marshalValue('o', bad, 'l')).toThrowError(/invalid dbus object path|must start/)
    }
    // 256 chars exceeds the 255 limit.
    expect(() => marshalValue('o', `/${'a'.repeat(255)}`, 'l')).toThrowError(/invalid dbus object path/)
  })

  it('validates bus names on the message header', () => {
    const base: DbusMessage = {
      type: 'method_call',
      flags: 0,
      serial: 1,
      path: '/a',
      interface: 'org.x.Y',
      member: 'M',
      bodySignature: '',
      body: []
    }
    expect(() => marshalMessage({ ...base, destination: ':1.42' }, 'l')).not.toThrow()
    expect(() => marshalMessage({ ...base, destination: 'org.a.b' }, 'l')).not.toThrow()
    for (const bad of ['', ':', 'org..a', 'org.1a', 'org.a.', '1org.a', 'a b']) {
      expect(() => marshalMessage({ ...base, destination: bad }, 'l')).toThrowError(/bus name/)
    }
  })

  it('validates interface names', () => {
    const base: DbusMessage = {
      type: 'method_call',
      flags: 0,
      serial: 1,
      path: '/a',
      member: 'M',
      bodySignature: '',
      body: []
    }
    expect(() => marshalMessage({ ...base, interface: 'org.x.Y' }, 'l')).not.toThrow()
    // No dot, or a unique name used as an interface.
    expect(() => marshalMessage({ ...base, interface: 'NoDot' }, 'l')).toThrowError(/interface name/)
    expect(() => marshalMessage({ ...base, interface: ':1.42' }, 'l')).toThrowError(/interface name/)
  })
})

// ---------------------------------------------------------------------------
// Writer primitives
// ---------------------------------------------------------------------------

describe('DbusWriter', () => {
  it('rejects out-of-range and non-integer values', () => {
    const w = new DbusWriter()
    expect(() => w.writeByte(256)).toThrowError(/out of range/)
    expect(() => w.writeByte(-1)).toThrowError(/out of range/)
    expect(() => w.writeByte(1.5)).toThrowError(/out of range/)
    expect(() => w.writeInt32(0x80000000, 'l')).toThrowError(/out of range/)
    expect(() => w.writeInt32(-0x80000001, 'l')).toThrowError(/out of range/)
    expect(() => w.writeInt32(0.5, 'l')).toThrowError(/out of range/)
    expect(() => w.writeUint16(65536, 'l')).toThrowError(/out of range/)
    expect(() => w.writeInt16(-32769, 'l')).toThrowError(/out of range/)
    expect(() => w.writeUint32(-1, 'l')).toThrowError(/out of range/)
  })

  it('requires bigint for the 64-bit codes', () => {
    const w = new DbusWriter()
    expect(() => w.writeInt64(5 as unknown as bigint, 'l')).toThrowError(/64-bit integer out of range/)
    expect(() => w.writeInt64(9223372036854775808n, 'l')).toThrowError(/out of range/)
    expect(() => w.writeUint64(-1n, 'l')).toThrowError(/out of range/)
    expect(() => w.writeInt64(-9223372036854775808n, 'l')).not.toThrow()
  })

  it('rejects non-finite doubles and non-boolean booleans', () => {
    const w = new DbusWriter()
    expect(() => w.writeDouble(Number.POSITIVE_INFINITY, 'l')).toThrowError(/must be finite/)
    expect(() => w.writeDouble(Number.NaN, 'l')).toThrowError(/must be finite/)
  })

  it('align pads with zero bytes', () => {
    const w = new DbusWriter()
    w.writeByte(1)
    w.align(8) // pads to offset 8 (7 zero bytes)
    w.writeByte(2) // written at offset 8
    expectBytes(w.toBuffer(), [1, 0, 0, 0, 0, 0, 0, 0, 2])
    expect(w.length).toBe(9)
  })

  it('writeText computes the byte length, not the char length', () => {
    // 'é' is two UTF-8 bytes: length 2, bytes C3 A9, NUL.
    const w = new DbusWriter()
    w.writeText('é', 'l', 's')
    expectBytes(w.toBuffer(), [2, 0, 0, 0, 0xc3, 0xa9, 0])
  })

  it('writeSignatureText validates the signature it writes', () => {
    const w = new DbusWriter()
    expect(() => w.writeSignatureText('z')).toThrowError(/unknown dbus type code/)
    expect(() => w.writeSignatureText('')).toThrowError(/length out of range/)
    expect(() => w.writeSignatureText('y'.repeat(256))).toThrowError(/length out of range/)
  })

  it('patchUint32 refuses to patch outside the written region', () => {
    const w = new DbusWriter()
    w.writeUint32(0, 'l')
    expect(() => w.patchUint32(4, 1, 'l')).toThrowError(/outside the written region/)
  })
})

// ---------------------------------------------------------------------------
// Marshalling — hand-computed byte vectors
// ---------------------------------------------------------------------------

describe('marshalValue', () => {
  it('basic little-endian vectors (hand-computed)', () => {
    // BYTE 7
    expectBytes(marshalValue('y', 7, 'l'), [0x07])
    // BOOLEAN true is uint32 1, 4-aligned
    expectBytes(marshalValue('b', true, 'l'), [1, 0, 0, 0])
    expectBytes(marshalValue('b', false, 'l'), [0, 0, 0, 0])
    // INT16 -300 = 0xFED4 little-endian → D4 FE
    expectBytes(marshalValue('n', -300, 'l'), [0xd4, 0xfe])
    // UINT16 65535
    expectBytes(marshalValue('q', 0xffff, 'l'), [0xff, 0xff])
    // INT32 -2 → 0xFFFFFFFE little-endian
    expectBytes(marshalValue('i', -2, 'l'), [0xfe, 0xff, 0xff, 0xff])
    // UINT32 max
    expectBytes(marshalValue('u', 0xffffffff, 'l'), [0xff, 0xff, 0xff, 0xff])
    // INT64 -1n → eight 0xFF
    expectBytes(marshalValue('x', -1n, 'l'), [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    // UINT64 max
    expectBytes(marshalValue('t', 18446744073709551615n, 'l'), [
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff
    ])
    // DOUBLE 1.5 = 0x3FF8000000000000, little-endian byte order
    expectBytes(marshalValue('d', 1.5, 'l'), [0, 0, 0, 0, 0, 0, 0xf8, 0x3f])
    // STRING "hi": uint32 length 2, 'h','i', NUL — 4-aligned, so no padding here
    expectBytes(marshalValue('s', 'hi', 'l'), [2, 0, 0, 0, 0x68, 0x69, 0])
    // OBJECT_PATH "/a/b": length 4
    expectBytes(marshalValue('o', '/a/b', 'l'), [4, 0, 0, 0, 0x2f, 0x61, 0x2f, 0x62, 0])
    // SIGNATURE "ai": length byte 2, 'a','i', NUL — 1-aligned
    expectBytes(marshalValue('g', 'ai', 'l'), [2, 0x61, 0x69, 0])
    // UNIX_FD is an in-band uint32 index
    expectBytes(marshalValue('h', 3, 'l'), [3, 0, 0, 0])
  })

  it('basic big-endian vectors (hand-computed)', () => {
    expectBytes(marshalValue('s', 'hi', 'B'), [0, 0, 0, 2, 0x68, 0x69, 0])
    expectBytes(marshalValue('i', -2, 'B'), [0xff, 0xff, 0xff, 0xfe])
    expectBytes(marshalValue('u', 0x01020304, 'B'), [1, 2, 3, 4])
    expectBytes(marshalValue('n', -300, 'B'), [0xfe, 0xd4])
    expectBytes(marshalValue('d', 1.5, 'B'), [0x3f, 0xf8, 0, 0, 0, 0, 0, 0])
    expectBytes(marshalValue('x', 1n, 'B'), [0, 0, 0, 0, 0, 0, 0, 1])
    expectBytes(marshalValue('g', 'is', 'B'), [2, 0x69, 0x73, 0])
  })

  it('struct (is) at the buffer start needs no padding (hand-computed)', () => {
    // struct aligns to 8; offset 0 is aligned.
    // i=1 → 01 00 00 00; s="a" → 01 00 00 00 'a' 00.
    expectBytes(marshalValue('(is)', [1, 'a'], 'l'), [
      1, 0, 0, 0, // int32 1
      1, 0, 0, 0, 0x61, 0 // string "a"
    ])
  })

  it('struct after a byte is padded to the 8-byte boundary (hand-computed)', () => {
    // marshalValues writes y=7 (one byte), then the struct must align to 8:
    // seven zero pad bytes, then i=1 and s="a".
    expectBytes(marshalValues('y(is)', [7, [1, 'a']], 'l'), [
      0x07, // y
      0, 0, 0, 0, 0, 0, 0, // 7 pad bytes to the 8-boundary
      1, 0, 0, 0, // i
      1, 0, 0, 0, 0x61, 0 // s "a"
    ])
  })

  it('array of structs a(is): the length counts aligned element bytes (hand-computed)', () => {
    // Layout, little-endian, for [(1,"a"), (2,"b")]:
    //   offset 0..3   uint32 array length (patched to 26 below)
    //   offset 4..7    padding to 8-align the first struct (NOT counted)
    //   offset 8..17   struct #1: i=1, s="a"   (10 bytes)
    //   offset 18..23  padding to 8-align struct #2 (counted in the length)
    //   offset 24..33  struct #2: i=2, s="b"
    // The array length counts element bytes from the aligned first element:
    // 34 - 8 = 26 = 0x1a.
    expectBytes(marshalValue('a(is)', [[1, 'a'], [2, 'b']], 'l'), [
      0x1a, 0, 0, 0, // uint32 length 26
      0, 0, 0, 0, // pad to 8 for the first struct
      1, 0, 0, 0, // struct[0].i = 1
      1, 0, 0, 0, 0x61, 0, // struct[0].s = "a"
      0, 0, 0, 0, 0, 0, // 6 pad bytes to 8-align struct[1] (counted)
      2, 0, 0, 0, // struct[1].i = 2
      1, 0, 0, 0, 0x62, 0 // struct[1].s = "b"
    ])
  })

  it('array of strings as: inter-element padding is counted in the length (hand-computed)', () => {
    // ["a","bb"]: length at 0..3; elements 4-aligned:
    //   "a" at 4..9 (6 bytes); "bb" needs 4-alignment at 10 → 2 pad bytes
    //   (counted); "bb" at 12..18 (7 bytes). Element bytes = 19 - 4 = 15.
    expectBytes(marshalValue('as', ['a', 'bb'], 'l'), [
      15, 0, 0, 0, // uint32 length 15
      1, 0, 0, 0, 0x61, 0, // "a"
      0, 0, // padding before "bb" (counted in the length)
      2, 0, 0, 0, 0x62, 0x62, 0 // "bb"
    ])
  })

  it('empty array marshals to the zero length plus element alignment', () => {
    // 'ai': the length at 0..3 and the element start (4-aligned) coincide.
    expectBytes(marshalValue('ai', [], 'l'), [0, 0, 0, 0])
    // 'a(is)': the struct elements need 8-alignment, so the padding between
    // the length and the aligned element start is still written.
    expectBytes(marshalValue('a(is)', [], 'l'), [0, 0, 0, 0, 0, 0, 0, 0])
  })

  it('variant v{s "hi"} (hand-computed)', () => {
    // Variant: align 8 (0 is aligned), signature "s" → 01 's' 00, then the
    // string must 4-align at offset 3 → one pad byte, then length 2, "hi", NUL.
    expectBytes(marshalValue('v', { signature: 's', value: 'hi' }, 'l'), [
      1, 0x73, 0, // signature "s"
      0, // pad to 4 for the string body
      2, 0, 0, 0, 0x68, 0x69, 0 // "hi"
    ])
  })

  it('variant with an int32 payload (hand-computed)', () => {
    expectBytes(marshalValue('v', { signature: 'i', value: 5 }, 'l'), [
      1, 0x69, 0, // signature "i"
      0, // pad to 4
      5, 0, 0, 0
    ])
  })

  it('standalone dict entry {sv} (hand-computed)', () => {
    // {sv} aligns to 8. key "key": len 3 + 'k','e','y' + NUL (8 bytes).
    // value variant: 8-aligned at 8; signature "i" (3 bytes); pad 1; int 5.
    expectBytes(marshalValue('{sv}', ['key', { signature: 'i', value: 5 }], 'l'), [
      3, 0, 0, 0, 0x6b, 0x65, 0x79, 0, // "key"
      1, 0x69, 0, 0, // variant signature "i" + pad to 4
      5, 0, 0, 0 // int32 5
    ])
  })

  it('array of dict entries a{sv} (hand-computed)', () => {
    // Array length counts from the aligned element start (offset 8): the
    // entry occupies 8..23 → 16 bytes = 0x10.
    expectBytes(
      marshalValue('a{sv}', [['key', { signature: 'i', value: 5 }]], 'l'),
      [
        0x10, 0, 0, 0, // uint32 length 16
        0, 0, 0, 0, // pad to 8 for the first dict entry (not counted)
        3, 0, 0, 0, 0x6b, 0x65, 0x79, 0, // "key"
        1, 0x69, 0, 0, // variant signature "i"
        5, 0, 0, 0 // int32 5
      ]
    )
  })

  it('strict type errors for mismatched values', () => {
    expect(() => marshalValue('b', 1 as unknown as boolean, 'l')).toThrowError(/BOOLEAN must be a JS boolean/)
    expect(() => marshalValue('s', 5 as unknown as string, 'l')).toThrowError(/STRING must be a string/)
    expect(() => marshalValue('s', 'a\0b', 'l')).toThrowError(/without NUL/)
    expect(() => marshalValue('i', 'x' as unknown as number, 'l')).toThrowError(/out of range/)
    expect(() => marshalValue('(is)', [1], 'l')).toThrowError(/struct expects 2 fields/)
    expect(() => marshalValue('(is)', ['a', 'b'], 'l')).toThrowError(/out of range/)
    expect(() => marshalValue('{sv}', ['k'], 'l')).toThrowError(/dict entry expects/)
    expect(() => marshalValue('ai', 5 as unknown as number[], 'l')).toThrowError(/must be a JS array/)
    expect(() => marshalValue('v', { signature: 'is', value: [1, 'a'] } as unknown, 'l')).toThrowError(
      /one complete type/
    )
    expect(() => marshalValue('v', 'not-a-variant', 'l')).toThrowError(/requires \{ signature, value \}/)
  })

  it('refuses multi-type signatures (marshalValue) and count mismatches (marshalValues)', () => {
    expect(() => marshalValue('is', [1, 'a'], 'l')).toThrowError(/exactly one complete type/)
    expect(() => marshalValues('is', [1], 'l')).toThrowError(/values for signature/)
    expect(() => marshalValues('i', [1, 2], 'l')).toThrowError(/values for signature/)
    expectBytes(marshalValues('is', [-2, 'hi'], 'l'), [
      0xfe, 0xff, 0xff, 0xff, // -2
      2, 0, 0, 0, 0x68, 0x69, 0 // "hi"
    ])
  })

  it('unknown signature codes throw before any byte is written', () => {
    expect(() => marshalValue('z', 1, 'l')).toThrowError(/unknown dbus type code/)
  })
})

// ---------------------------------------------------------------------------
// Demarshalling
// ---------------------------------------------------------------------------

describe('demarshalValue', () => {
  it('round-trips every basic type in both endiannesses', () => {
    const cases: ReadonlyArray<[string, unknown]> = [
      ['y', 7],
      ['b', true],
      ['b', false],
      ['n', -300],
      ['q', 65535],
      ['i', -2],
      ['u', 0xffffffff],
      ['x', -9007199254740993n],
      ['t', 18446744073709551615n],
      ['d', 1.5],
      ['d', -0.25],
      ['s', 'hi'],
      ['s', 'ünïcode ✓'],
      ['o', '/org/freedesktop/DBus'],
      ['g', 'a(is)'],
      ['h', 3]
    ]
    for (const [sig, value] of cases) {
      for (const endian of ['l', 'B'] as const) {
        expect(demarshalValue(sig, marshalValue(sig, value, endian), endian)).toEqual(value)
      }
    }
  })

  it('round-trips arrays, structs, variants, dict entries and nesting', () => {
    const cases: ReadonlyArray<[string, unknown]> = [
      ['ai', []],
      ['ai', [1, 2, 3, -7]],
      ['as', ['a', 'bb', '']],
      ['a(is)', [[1, 'a'], [2, 'b'], [-3, 'longer string']]],
      ['(is)', [42, 'answer']],
      ['(yy)', [1, 2]],
      ['v', { signature: 's', value: 'hi' }],
      ['v', { signature: 'a(is)', value: [[1, 'a'], [2, 'b']] }],
      ['{sv}', ['key', { signature: 'i', value: 5 }]],
      ['a{sv}', [
        ['a', { signature: 'i', value: 1 }],
        ['b', { signature: 's', value: 'two' }]
      ]],
      ['a{sv}', []],
      ['a(is)', [[1, 'a'], [2, 'b']]],
      ['av', [{ signature: 'i', value: 1 }, { signature: 's', value: 'x' }]],
      ['(a{sv}i)', [[['k', { signature: 'u', value: 9 }]], -1]]
    ]
    for (const [sig, value] of cases) {
      for (const endian of ['l', 'B'] as const) {
        expect(demarshalValue(sig, marshalValue(sig, value, endian), endian)).toEqual(value)
      }
    }
  })

  it('refuses buffers that end mid-value', () => {
    expect(() => demarshalValue('i', Buffer.from([1, 2]), 'l')).toThrowError(/past the end/)
    expect(() => demarshalValue('s', Buffer.from([5, 0, 0, 0, 0x61]), 'l')).toThrowError(/past the end/)
    expect(() => demarshalValue('s', Buffer.alloc(0), 'l')).toThrowError(/past the end/)
    expect(() => demarshalValue('ai', Buffer.from([8, 0, 0, 0, 1, 0, 0]), 'l')).toThrowError(/past the end/)
  })

  it('refuses strings that are not NUL-terminated', () => {
    // length 2, 'h','i', but the terminator byte is 'x'.
    expect(() => demarshalValue('s', Buffer.from([2, 0, 0, 0, 0x68, 0x69, 0x78]), 'l')).toThrowError(
      /not NUL-terminated/
    )
  })

  it('refuses BOOLEAN wire values other than 0/1', () => {
    expect(() => demarshalValue('b', Buffer.from([2, 0, 0, 0]), 'l')).toThrowError(/must be 0\/1/)
  })

  it('refuses object paths that do not validate', () => {
    const badPath = marshalValue('s', 'not-a-path', 'l')
    expect(() => demarshalValue('o', badPath, 'l')).toThrowError(/object path/)
  })

  it('refuses invalid signatures on the wire', () => {
    // length 1, 'z', NUL — 'z' is not a type code.
    expect(() => demarshalValue('g', Buffer.from([1, 0x7a, 0]), 'l')).toThrowError(/unknown dbus type code/)
    // Signature not NUL-terminated.
    expect(() => demarshalValue('g', Buffer.from([1, 0x69, 0x69]), 'l')).toThrowError(/not NUL-terminated/)
  })

  it('refuses array lengths that overrun the buffer', () => {
    // Declares 8 bytes of elements but only 4 are present.
    expect(() => demarshalValue('ai', Buffer.from([8, 0, 0, 0, 1, 0, 0, 0]), 'l')).toThrowError(
      /past the end/
    )
  })

  it('refuses an array element crossing the declared boundary', () => {
    // Declares 5 element bytes: one int (4) fits, the second would cross.
    const bytes = Buffer.from([5, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0])
    expect(() => demarshalValue('ai', bytes, 'l')).toThrowError(/crossed|past the end/)
  })

  it('refuses multi-type signatures', () => {
    expect(() => demarshalValue('is', Buffer.alloc(0), 'l')).toThrowError(/exactly one complete type/)
  })

  it('reader exposes offset and remaining, and skip refuses to run past the end', () => {
    const r = new DbusReader(Buffer.from([1, 2, 3]), 'l')
    expect(r.offset).toBe(0)
    expect(r.remaining).toBe(3)
    r.skip(2)
    expect(r.offset).toBe(2)
    expect(r.remaining).toBe(1)
    expect(() => r.skip(2)).toThrowError(/past the end/)
    expect(() => r.skip(-1)).toThrowError(/past the end/)
  })
})

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

describe('marshalMessage / demarshalMessage', () => {
  const callMessage: DbusMessage = {
    type: 'method_call',
    flags: 0,
    serial: 1,
    path: '/org/a',
    interface: 'org.x.Y',
    member: 'M',
    bodySignature: '',
    body: []
  }

  it('produces the exact hand-computed 88-byte little-endian method call', () => {
    // Fixed header:
    //   0:     0x6c 'l' little-endian
    //   1:     0x01 method_call
    //   2:     0x00 flags
    //   3:     0x01 protocol version
    //   4..7:  body length 0
    //   8..11: serial 1
    //   12..15: header-fields array length = 66 (element bytes from offset 16)
    // Fields, each an 8-aligned (yv) struct with the variant 8-aligned after
    // the code byte:
    //   16: 0x01 PATH, 17..23 pad, 24..26 sig "o", 27 pad, 28..31 len 6,
    //       32..37 "/org/a", 38 NUL
    //   39: pad to 40, 40: 0x02 INTERFACE, 41..47 pad, 48..50 sig "s",
    //       51 pad, 52..55 len 7, 56..62 "org.x.Y", 63 NUL
    //   64: 0x03 MEMBER, 65..71 pad, 72..74 sig "s", 75 pad, 76..79 len 1,
    //       80 'M', 81 NUL
    //   82..87: padding to the 8-byte header boundary → total 88, body 0.
    const bytes = marshalMessage(callMessage, 'l')
    expectBytes(bytes, [
      0x6c, 0x01, 0x00, 0x01, // endianness, type, flags, version
      0, 0, 0, 0, // body length 0
      1, 0, 0, 0, // serial 1
      0x42, 0, 0, 0, // header array length 66
      0x01, // PATH code
      0, 0, 0, 0, 0, 0, 0, // pad to 8 for the variant
      1, 0x6f, 0, // signature "o"
      0, // pad to 4 for the string
      6, 0, 0, 0, // "/org/a".length
      0x2f, 0x6f, 0x72, 0x67, 0x2f, 0x61, // "/org/a"
      0, // NUL
      0, // pad to 8 for the next struct
      0x02, // INTERFACE code
      0, 0, 0, 0, 0, 0, 0, // pad
      1, 0x73, 0, // signature "s"
      0, // pad
      7, 0, 0, 0, // "org.x.Y".length
      0x6f, 0x72, 0x67, 0x2e, 0x78, 0x2e, 0x59, // "org.x.Y"
      0, // NUL
      0x03, // MEMBER code (64 is already 8-aligned)
      0, 0, 0, 0, 0, 0, 0, // pad
      1, 0x73, 0, // signature "s"
      0, // pad
      1, 0, 0, 0, // "M".length
      0x4d, // 'M'
      0, // NUL
      0, 0, 0, 0, 0, 0 // header padding to 88
    ])
    expect(bytes.length).toBe(88)
    expect(dbusMessageWireSize(bytes)).toBe(88)
  })

  it('round-trips the method call with all header fields', () => {
    const { message, end } = demarshalMessage(marshalMessage(callMessage, 'l'))
    expect(end).toBe(88)
    expect(message.type).toBe('method_call')
    expect(message.flags).toBe(0)
    expect(message.serial).toBe(1)
    expect(message.path).toBe('/org/a')
    expect(message.interface).toBe('org.x.Y')
    expect(message.member).toBe('M')
    expect(message.bodySignature).toBe('')
    expect(message.body).toEqual([])
    expect(message.destination).toBeUndefined()
  })

  it('round-trips a method return with an int32+string body and routing fields', () => {
    const msg: DbusMessage = {
      type: 'method_return',
      flags: 0,
      serial: 7,
      replySerial: 3,
      destination: ':1.42',
      sender: ':1.7',
      bodySignature: 'is',
      body: [-2, 'hi']
    }
    for (const endian of ['l', 'B'] as const) {
      const bytes = marshalMessage(msg, endian)
      expect(bytes.readUInt8(0)).toBe(endian === 'l' ? 0x6c : 0x42)
      const { message } = demarshalMessage(bytes)
      expect(message.type).toBe('method_return')
      expect(message.replySerial).toBe(3)
      expect(message.destination).toBe(':1.42')
      expect(message.sender).toBe(':1.7')
      expect(message.bodySignature).toBe('is')
      expect(message.body).toEqual([-2, 'hi'])
    }
  })

  it('round-trips an error return with an error name and body', () => {
    const msg: DbusMessage = {
      type: 'error',
      flags: 0,
      serial: 9,
      replySerial: 4,
      errorName: 'org.a.Error.Boom',
      destination: ':1.42',
      bodySignature: 's',
      body: ['it boomed']
    }
    const { message } = demarshalMessage(marshalMessage(msg, 'l'))
    expect(message.type).toBe('error')
    expect(message.errorName).toBe('org.a.Error.Boom')
    expect(message.replySerial).toBe(4)
    expect(message.body).toEqual(['it boomed'])
  })

  it('round-trips a signal with an array body and the no-reply flag', () => {
    const msg: DbusMessage = {
      type: 'signal',
      flags: 0x01 | 0x02,
      serial: 11,
      path: '/org/a/Sig',
      interface: 'org.a.Sig',
      member: 'Changed',
      bodySignature: 'as',
      body: [['x', 'y']]
    }
    const { message } = demarshalMessage(marshalMessage(msg, 'l'))
    expect(message.type).toBe('signal')
    expect(message.flags).toBe(3)
    expect(message.bodySignature).toBe('as')
    expect(message.body).toEqual([['x', 'y']])
  })

  it('round-trips the UNIX_FDS header field when present', () => {
    const msg: DbusMessage = {
      type: 'method_return',
      flags: 0,
      serial: 12,
      replySerial: 5,
      unixFds: 2,
      bodySignature: '',
      body: []
    }
    const { message } = demarshalMessage(marshalMessage(msg, 'l'))
    expect(message.unixFds).toBe(2)
  })

  it('demarshals two back-to-back messages at an offset', () => {
    const first = marshalMessage(callMessage, 'l')
    const second = marshalMessage(
      { ...callMessage, serial: 2, member: 'N', bodySignature: 'i', body: [9] },
      'l'
    )
    const both = Buffer.concat([first, second])
    const one = demarshalMessage(both, 0)
    expect(one.end).toBe(first.length)
    expect(one.message.member).toBe('M')
    const two = demarshalMessage(both, one.end)
    expect(two.message.member).toBe('N')
    expect(two.message.body).toEqual([9])
    expect(two.end).toBe(both.length)
  })

  it('rejects invalid serials', () => {
    expect(() => marshalMessage({ ...callMessage, serial: 0 }, 'l')).toThrowError(/serial/)
    expect(() => marshalMessage({ ...callMessage, serial: -3 }, 'l')).toThrowError(/serial/)
    expect(() => marshalMessage({ ...callMessage, serial: 1.5 }, 'l')).toThrowError(/serial/)
  })

  it('rejects invalid body signatures', () => {
    expect(() =>
      marshalMessage({ ...callMessage, bodySignature: 'y'.repeat(256), body: [] }, 'l')
    ).toThrowError(/exceeds 255/)
    expect(() =>
      marshalMessage({ ...callMessage, bodySignature: 'z', body: [1] }, 'l')
    ).toThrowError(/unknown dbus type code/)
  })

  it('rejects a bad endianness byte, message type and protocol version', () => {
    const bytes = marshalMessage(callMessage, 'l')
    const badEndian = Buffer.from(bytes)
    badEndian.writeUInt8(0, 0)
    expect(() => demarshalMessage(badEndian)).toThrowError(/endianness/)
    const badType = Buffer.from(bytes)
    badType.writeUInt8(5, 1)
    expect(() => demarshalMessage(badType)).toThrowError(/unknown dbus message type/)
    const badVersion = Buffer.from(bytes)
    badVersion.writeUInt8(2, 3)
    expect(() => demarshalMessage(badVersion)).toThrowError(/protocol version/)
  })

  it('rejects a message shorter than the fixed header', () => {
    expect(() => demarshalMessage(Buffer.alloc(15))).toThrowError(/shorter than the fixed header/)
  })

  it('rejects a message whose declared size overruns the buffer', () => {
    const bytes = marshalMessage({ ...callMessage, bodySignature: 'i', body: [1] }, 'l')
    expect(() => demarshalMessage(bytes.subarray(0, bytes.length - 2))).toThrowError(/past the end/)
  })

  it('enforces required header fields per message type', () => {
    // method_call without member (interface present): marshals, demarshal refuses.
    const noMember = marshalMessage(
      { type: 'method_call', flags: 0, serial: 1, path: '/a', interface: 'org.x.Y', bodySignature: '', body: [] },
      'l'
    )
    expect(() => demarshalMessage(noMember)).toThrowError(/INTERFACE and MEMBER/)
    const noPath = marshalMessage(
      { type: 'method_call', flags: 0, serial: 1, interface: 'org.x.Y', member: 'M', bodySignature: '', body: [] },
      'l'
    )
    expect(() => demarshalMessage(noPath)).toThrowError(/PATH/)
    const signalNoIface = marshalMessage(
      { type: 'signal', flags: 0, serial: 1, path: '/a', member: 'Changed', bodySignature: '', body: [] },
      'l'
    )
    expect(() => demarshalMessage(signalNoIface)).toThrowError(/signal requires/)
    const returnNoReply = marshalMessage(
      { type: 'method_return', flags: 0, serial: 1, bodySignature: '', body: [] },
      'l'
    )
    expect(() => demarshalMessage(returnNoReply)).toThrowError(/REPLY_SERIAL/)
    const errorNoName = marshalMessage(
      { type: 'error', flags: 0, serial: 1, replySerial: 1, bodySignature: '', body: [] },
      'l'
    )
    expect(() => demarshalMessage(errorNoName)).toThrowError(/ERROR_NAME/)
  })
})

describe('DbusMessageReader', () => {
  const callMessage: DbusMessage = {
    type: 'method_call',
    flags: 0,
    serial: 1,
    path: '/org/a',
    interface: 'org.x.Y',
    member: 'M',
    bodySignature: 'is',
    body: [5, 'x']
  }

  it('holds back partial messages fed in arbitrary chunks', () => {
    const bytes = marshalMessage(callMessage, 'l')
    const reader = new DbusMessageReader()
    expect(reader.push(bytes.subarray(0, 3))).toEqual([])
    expect(reader.buffered).toBe(3)
    expect(reader.push(bytes.subarray(3, 16))).toEqual([])
    expect(reader.buffered).toBe(16)
    expect(reader.push(bytes.subarray(16, 40))).toEqual([])
    const messages = reader.push(bytes.subarray(40))
    expect(messages).toHaveLength(1)
    expect(messages[0].body).toEqual([5, 'x'])
    expect(reader.buffered).toBe(0)
  })

  it('delivers two complete messages arriving in one chunk', () => {
    const a = marshalMessage(callMessage, 'l')
    const b = marshalMessage({ ...callMessage, serial: 2, body: [6, 'y'] }, 'l')
    const reader = new DbusMessageReader()
    const messages = reader.push(Buffer.concat([a, b]))
    expect(messages).toHaveLength(2)
    expect(messages[0].serial).toBe(1)
    expect(messages[1].serial).toBe(2)
    expect(messages[1].body).toEqual([6, 'y'])
  })

  it('ignores empty chunks', () => {
    const reader = new DbusMessageReader()
    expect(reader.push(new Uint8Array(0))).toEqual([])
    expect(reader.buffered).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// SASL EXTERNAL handshake
// ---------------------------------------------------------------------------

describe('SaslExternalClient', () => {
  const guid = '0123456789abcdef0123456789abcdef'

  it('hex-encodes the decimal uid', () => {
    expect(dbusUidHex(0)).toBe('30')
    expect(dbusUidHex(1000)).toBe('31303030')
    expect(dbusUidHex(424242)).toBe('343234323432')
    expect(() => dbusUidHex(-1)).toThrowError(/non-negative/)
    expect(() => dbusUidHex(1.5)).toThrowError(/non-negative/)
  })

  it('starts with AUTH EXTERNAL <uid-hex>', () => {
    const sasl = new SaslExternalClient({ uid: 1000, negotiateUnixFds: false })
    expect(sasl.startLine()).toBe('AUTH EXTERNAL 31303030')
    expect(sasl.done).toBe(false)
    expect(sasl.receivedGuid).toBe('')
  })

  it('completes on OK without fd negotiation', () => {
    const sasl = new SaslExternalClient({ uid: 1000, negotiateUnixFds: false })
    const step = sasl.handleServerLine(`OK ${guid}`)
    expect(step).toEqual({ kind: 'send-and-complete', lines: ['BEGIN'], guid })
    expect(sasl.done).toBe(true)
    expect(sasl.receivedGuid).toBe(guid)
  })

  it('negotiates unix fds when asked: OK → NEGOTIATE_UNIX_FD → AGREE_UNIX_FD → BEGIN', () => {
    const sasl = new SaslExternalClient({ uid: 0, negotiateUnixFds: true })
    const ok = sasl.handleServerLine(`OK ${guid}`)
    expect(ok).toEqual({ kind: 'send', lines: ['NEGOTIATE_UNIX_FD'] })
    expect(sasl.done).toBe(false)
    const agree = sasl.handleServerLine('AGREE_UNIX_FD')
    expect(agree).toEqual({ kind: 'send-and-complete', lines: ['BEGIN'], guid })
    expect(sasl.done).toBe(true)
  })

  it('answers a DATA challenge with the uid hex', () => {
    const sasl = new SaslExternalClient({ uid: 7, negotiateUnixFds: false })
    const step = sasl.handleServerLine('DATA 2f00')
    expect(step).toEqual({ kind: 'send', lines: [dbusUidHex(7)] })
    // The handshake can still complete afterwards.
    const ok = sasl.handleServerLine(`OK ${guid}`)
    expect(ok.kind).toBe('send-and-complete')
  })

  it('fails on a malformed guid', () => {
    const sasl = new SaslExternalClient({ uid: 0, negotiateUnixFds: false })
    const step = sasl.handleServerLine('OK nothex')
    expect(step.kind).toBe('failed')
    if (step.kind !== 'failed') throw new Error('unreachable')
    expect(step.reason).toMatch(/malformed guid/)
    expect(sasl.done).toBe(true)
  })

  it('fails with the offered mechanisms on REJECTED', () => {
    const sasl = new SaslExternalClient({ uid: 0, negotiateUnixFds: false })
    const step = sasl.handleServerLine('REJECTED EXTERNAL DBUS_COOKIE_SHA1 ANONYMOUS')
    expect(step.kind).toBe('failed')
    if (step.kind !== 'failed') throw new Error('unreachable')
    expect(step.mechanisms).toEqual(['EXTERNAL', 'DBUS_COOKIE_SHA1', 'ANONYMOUS'])
    expect(step.reason).toMatch(/rejected EXTERNAL/)
  })

  it('fails on server ERROR lines and unrecognized lines', () => {
    const a = new SaslExternalClient({ uid: 0, negotiateUnixFds: false })
    expect(a.handleServerLine('ERROR nope').kind).toBe('failed')
    const b = new SaslExternalClient({ uid: 0, negotiateUnixFds: false })
    const step = b.handleServerLine('WHAT IS THIS')
    expect(step.kind).toBe('failed')
    if (step.kind !== 'failed') throw new Error('unreachable')
    expect(step.reason).toMatch(/unrecognized server line/)
  })

  it('rejects AGREE_UNIX_FD that was never negotiated', () => {
    const sasl = new SaslExternalClient({ uid: 0, negotiateUnixFds: false })
    const step = sasl.handleServerLine('AGREE_UNIX_FD')
    expect(step.kind).toBe('failed')
    if (step.kind !== 'failed') throw new Error('unreachable')
    expect(step.reason).toMatch(/without NEGOTIATE_UNIX_FD/)
  })

  it('fails on any line after completion, and stays failed once failed', () => {
    const sasl = new SaslExternalClient({ uid: 0, negotiateUnixFds: false })
    expect(sasl.handleServerLine(`OK ${guid}`).kind).toBe('send-and-complete')
    const late = sasl.handleServerLine('OK ' + guid)
    expect(late.kind).toBe('failed')
    if (late.kind !== 'failed') throw new Error('unreachable')
    expect(late.reason).toMatch(/after the handshake completed/)

    const b = new SaslExternalClient({ uid: 0, negotiateUnixFds: false })
    expect(b.handleServerLine('REJECTED').kind).toBe('failed')
    expect(b.handleServerLine(`OK ${guid}`).kind).toBe('failed')
    const lateB = b.handleServerLine(`OK ${guid}`)
    expect(lateB.kind).toBe('failed')
    if (lateB.kind !== 'failed') throw new Error('unreachable')
    expect(lateB.reason).toMatch(/already failed/)
  })
})

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

describe('parseDbusAddresses', () => {
  it('parses unix path, abstract and tcp addresses', () => {
    expect(parseDbusAddresses('unix:path=/run/user/1000/bus')).toEqual([
      { transport: 'unix', options: { path: '/run/user/1000/bus' }, raw: 'unix:path=/run/user/1000/bus' }
    ])
    expect(parseDbusAddresses('unix:abstract=/tmp/x-guide')).toHaveLength(1)
    const tcp = parseDbusAddresses('tcp:host=localhost,port=1234')
    expect(tcp[0].transport).toBe('tcp')
    expect(tcp[0].options).toEqual({ host: 'localhost', port: '1234' })
  })

  it('parses multiple addresses and skips empty segments', () => {
    const parsed = parseDbusAddresses('unix:path=/a;unix:abstract=/b;;')
    expect(parsed).toHaveLength(2)
    expect(parsed[0].options.path).toBe('/a')
    expect(parsed[1].options.abstract).toBe('/b')
  })

  it('percent-decodes option values', () => {
    const parsed = parseDbusAddresses('unix:path=%2Ftmp%2Fdbus%25abc')
    expect(parsed[0].options.path).toBe('/tmp/dbus%abc')
  })

  it('rejects garbage', () => {
    for (const bad of [
      '',
      'nopath',
      'foo:path=/a',
      'unix:',
      'unix:path',
      'unix:unknown=/a',
      'tcp:host=x',
      'tcp:port=1',
      'unix:path=%zz',
      'unix:path=%2'
    ]) {
      expect(() => parseDbusAddresses(bad)).toThrowError(
        /address|transport|option|escape|host and port/
      )
    }
  })
})

// ---------------------------------------------------------------------------
// Loopback transport
// ---------------------------------------------------------------------------

describe('LoopbackTransport / createLoopbackPair', () => {
  it('delivers writes to the paired peer synchronously', () => {
    const { left, right } = createLoopbackPair()
    const seen: number[][] = []
    right.onData((chunk) => seen.push(Array.from(chunk)))
    left.write(Buffer.from([1, 2]))
    left.write(Buffer.from([3]))
    expect(seen).toEqual([[1, 2], [3]])
  })

  it('an unpaired transport refuses to write', () => {
    const solo = new LoopbackTransport()
    expect(() => solo.write(Buffer.from([1]))).toThrowError(/never paired/)
  })

  it('close fires both handlers exactly once and blocks further writes', () => {
    const { left, right } = createLoopbackPair()
    const ownClose: Array<Error | null> = []
    const peerClose: Array<Error | null> = []
    left.onClose((e) => ownClose.push(e))
    right.onClose((e) => peerClose.push(e))
    left.close()
    expect(ownClose).toEqual([null])
    expect(peerClose).toHaveLength(1)
    expect(peerClose[0]).toBeInstanceOf(Error)
    expect(() => left.write(Buffer.from([1]))).toThrowError(/closed loopback/)
    // Double close is a no-op.
    left.close()
    expect(ownClose).toHaveLength(1)
    expect(peerClose).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// A scripted bus peer: a real in-process D-Bus server over the loopback pair
// ---------------------------------------------------------------------------

/**
 * Drives the other end of a loopback pair as a scripted bus daemon: it
 * answers the SASL handshake with OK (optionally AGREE_UNIX_FD), answers
 * `Hello` with a unique name, records every message the client sends, and
 * lets each test decide how to answer method calls.
 */
class ScriptedBusPeer {
  readonly received: DbusMessage[] = []
  private readonly reader = new DbusMessageReader()
  private lineBuf: Buffer = Buffer.alloc(0)
  private sawBegin = false
  private authAnswered = false
  private serial = 900
  readonly authBytes: Buffer[] = []

  constructor(
    private readonly transport: DbusTransport,
    private readonly opts: { guid: string; uniqueName: string }
  ) {
    this.transport.onData((chunk) => this.onData(chunk))
  }

  onCall: (message: DbusMessage) => void = () => undefined

  private onData(chunk: Uint8Array): void {
    let data = Buffer.from(chunk)
    if (!this.sawBegin) {
      if (data.length > 0 && data.readUInt8(0) === DBUS_SASL_INITIAL_BYTE) {
        this.authBytes.push(data.subarray(0, 1))
        data = data.subarray(1)
      }
      if (data.length === 0) return
      this.lineBuf = this.lineBuf.length === 0 ? data : Buffer.concat([this.lineBuf, data])
      while (true) {
        const lf = this.lineBuf.indexOf(0x0a)
        if (lf < 0) break
        let line = this.lineBuf.toString('ascii', 0, lf)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        this.lineBuf = this.lineBuf.subarray(lf + 1)
        if (line.startsWith('AUTH')) {
          this.authBytes.push(Buffer.from(line, 'ascii'))
          this.authAnswered = true
          this.transport.write(Buffer.from(`OK ${this.opts.guid}\r\n`, 'ascii'))
        } else if (line === 'NEGOTIATE_UNIX_FD') {
          this.authBytes.push(Buffer.from(line, 'ascii'))
          this.transport.write(Buffer.from('AGREE_UNIX_FD\r\n', 'ascii'))
        } else if (line === 'BEGIN') {
          this.sawBegin = true
        }
      }
      if (!this.sawBegin && this.lineBuf.length > 0) return
      if (!this.sawBegin) return
      const rest = this.lineBuf
      this.lineBuf = Buffer.alloc(0)
      if (rest.length > 0) for (const m of this.reader.push(rest)) this.accept(m)
      return
    }
    for (const m of this.reader.push(data)) this.accept(m)
  }

  private accept(message: DbusMessage): void {
    this.received.push(message)
    if (message.type === 'method_call' && message.interface === 'org.freedesktop.DBus' && message.member === 'Hello') {
      this.reply(message, { signature: 's', body: [this.opts.uniqueName] })
      return
    }
    this.onCall(message)
  }

  /** Send a method_return for `call` with the given body. */
  reply(call: DbusMessage, body: { signature: string; body: DbusMessage['body'] }): void {
    this.send({
      type: 'method_return',
      flags: 0,
      serial: ++this.serial,
      replySerial: call.serial,
      destination: call.sender,
      bodySignature: body.signature,
      body: body.body
    })
  }

  /** Send an error return for `call`. */
  replyError(call: DbusMessage, errorName: string, text: string): void {
    this.send({
      type: 'error',
      flags: 0,
      serial: ++this.serial,
      replySerial: call.serial,
      errorName,
      destination: call.sender,
      bodySignature: 's',
      body: [text]
    })
  }

  /** Send an arbitrary message (signals, calls) to the client. */
  send(message: Omit<DbusMessage, 'serial'> & { serial?: number }): void {
    this.transport.write(marshalMessage({ ...message, serial: message.serial ?? ++this.serial }, 'l'))
  }
}

/** Wire a client connection and its scripted peer. */
function makePair(opts: { guid?: string; uniqueName?: string } = {}): {
  conn: () => Promise<DbusConnection>
  peer: ScriptedBusPeer
  transport: DbusTransport
} {
  const { left, right } = createLoopbackPair()
  const peer = new ScriptedBusPeer(right, {
    guid: opts.guid ?? '0123456789abcdef0123456789abcdef',
    uniqueName: opts.uniqueName ?? ':1.42'
  })
  return { conn: () => DbusConnection.open(left, { uid: 1000 }), peer, transport: left }
}

describe('DbusConnection over the loopback pair', () => {
  it('performs the SASL handshake, Hello, calls and error returns', async () => {
    const { conn, peer } = makePair()
    const connection = await conn()
    expect(connection.busName).toBe(':1.42')
    expect(connection.isClosed).toBe(false)
    // The client sent the NUL byte and the AUTH line with the hex uid 1000.
    const auth = peer.authBytes.map((b) => b.toString('ascii')).join('')
    expect(auth.startsWith(String.fromCharCode(DBUS_SASL_INITIAL_BYTE))).toBe(true)
    expect(auth).toContain('AUTH EXTERNAL 31303030')

    peer.onCall = (call) => peer.reply(call, { signature: 'is', body: [42, 'reply'] })
    const body = await connection.call('org.a.Svc', '/org/a', 'org.a.Iface', 'Echo', {
      signature: '',
      values: []
    })
    expect(body).toEqual([42, 'reply'])
    expect(peer.received.some((m) => m.type === 'method_call' && m.member === 'Echo')).toBe(true)

    peer.onCall = (call) => peer.replyError(call, 'org.a.Error.Boom', 'it boomed')
    await expect(
      connection.call('org.a.Svc', '/org/a', 'org.a.Iface', 'Boom', { signature: '', values: [] })
    ).rejects.toThrowError(/org\.a\.Error\.Boom: it boomed/)
    connection.close()
  })

  it('skips Hello when asked and reports no bus name', async () => {
    const pair = createLoopbackPair()
    const peer = new ScriptedBusPeer(pair.right, { guid: 'a'.repeat(32), uniqueName: ':9.9' })
    const connection = await DbusConnection.open(pair.left, { uid: 0, hello: false })
    expect(connection.busName).toBeNull()
    // No Hello was sent: nothing the peer received is a method call.
    expect(peer.received.filter((m) => m.type === 'method_call')).toEqual([])
    connection.close()
  })

  it('allocates increasing serials for each call', async () => {
    const pair = createLoopbackPair()
    const peer = new ScriptedBusPeer(pair.right, { guid: 'b'.repeat(32), uniqueName: ':1.1' })
    const connection = await DbusConnection.open(pair.left, { uid: 0, hello: false })
    peer.onCall = (call) => peer.reply(call, { signature: '', body: [] })
    await connection.call('o.a', '/a', 'o.a.I', 'One', { signature: '', values: [] })
    await connection.call('o.a', '/a', 'o.a.I', 'Two', { signature: '', values: [] })
    const calls = peer.received.filter((m) => m.type === 'method_call')
    expect(calls.map((c) => c.serial)).toEqual([1, 2]) // no Hello: serials start at 1
    connection.close()
  })

  it('dispatches signals to registered handlers only', async () => {
    const pair = createLoopbackPair()
    const peer = new ScriptedBusPeer(pair.right, { guid: 'c'.repeat(32), uniqueName: ':1.5' })
    const connection = await DbusConnection.open(pair.left, { uid: 0, hello: false })
    const seen: string[] = []
    const off = connection.addSignalHandler('org.a.Sig', 'Changed', (message) => {
      seen.push(`${message.interface}.${message.member}:${String(message.body[0])}`)
    })
    peer.send({
      type: 'signal',
      flags: 0,
      path: '/org/a/Sig',
      interface: 'org.a.Sig',
      member: 'Changed',
      bodySignature: 's',
      body: ['one']
    })
    peer.send({
      type: 'signal',
      flags: 0,
      path: '/org/a/Sig',
      interface: 'org.a.Sig',
      member: 'Unrelated',
      bodySignature: 's',
      body: ['nope']
    })
    await tickUntil(() => seen.length === 1)
    expect(seen).toEqual(['org.a.Sig.Changed:one'])
    off()
    peer.send({
      type: 'signal',
      flags: 0,
      path: '/org/a/Sig',
      interface: 'org.a.Sig',
      member: 'Changed',
      bodySignature: 's',
      body: ['two']
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(seen).toEqual(['org.a.Sig.Changed:one'])
    connection.close()
  })

  it('hosts method handlers and answers unknown methods with UnknownMethod', async () => {
    const pair = createLoopbackPair()
    const peer = new ScriptedBusPeer(pair.right, { guid: 'd'.repeat(32), uniqueName: ':1.9' })
    const connection = await DbusConnection.open(pair.left, { uid: 0, hello: false })
    connection.addMethodHandler('/org/a', 'org.a.Iface', 'Ping', async (message) => ({
      body: [typeof message.body[0] === 'string' ? `${message.body[0]}!` : ''],
      signature: 's'
    }))
    connection.addMethodHandler('/org/a', 'org.a.Iface', 'Bad', async () => {
      throw new Error('handler exploded')
    })

    peer.send({
      type: 'method_call',
      flags: 0,
      path: '/org/a',
      interface: 'org.a.Iface',
      member: 'Ping',
      bodySignature: 's',
      body: ['ping']
    })
    await tickUntil(() => peer.received.some((m) => m.type === 'method_return'))
    const pong = peer.received.find((m) => m.type === 'method_return')
    expect(pong?.body).toEqual(['ping!'])

    peer.send({
      type: 'method_call',
      flags: 0,
      path: '/org/a',
      interface: 'org.a.Iface',
      member: 'Missing',
      bodySignature: '',
      body: []
    })
    await tickUntil(() => peer.received.some((m) => m.type === 'error' && m.errorName?.includes('UnknownMethod')))
    const unknown = peer.received.find((m) => m.type === 'error')
    expect(unknown?.errorName).toBe('org.freedesktop.DBus.Error.UnknownMethod')

    peer.send({
      type: 'method_call',
      flags: 0,
      path: '/org/a',
      interface: 'org.a.Iface',
      member: 'Bad',
      bodySignature: '',
      body: []
    })
    await tickUntil(() =>
      peer.received.some((m) => m.type === 'error' && m.errorName === 'org.freedesktop.DBus.Error.Failed')
    )
    const failed = peer.received.find((m) => m.type === 'error' && m.errorName?.endsWith('Failed'))
    expect(String(failed?.body[0])).toMatch(/handler exploded/)
    connection.close()
  })

  it('times out calls the peer never answers', async () => {
    const pair = createLoopbackPair()
    const peer = new ScriptedBusPeer(pair.right, { guid: 'e'.repeat(32), uniqueName: ':1.3' })
    const connection = await DbusConnection.open(pair.left, { uid: 0, hello: false })
    peer.onCall = () => undefined // deliberate silence
    await expect(
      connection.call('o.a', '/a', 'o.a.I', 'Hang', { signature: '', values: [] }, { timeoutMs: 60 })
    ).rejects.toThrowError(/timed out/)
    connection.close()
  })

  it('closing the connection rejects pending calls with CANCELLED', async () => {
    const pair = createLoopbackPair()
    const peer = new ScriptedBusPeer(pair.right, { guid: 'f'.repeat(32), uniqueName: ':1.4' })
    const connection = await DbusConnection.open(pair.left, { uid: 0, hello: false })
    peer.onCall = () => undefined
    const pending = connection.call('o.a', '/a', 'o.a.I', 'Hang', { signature: '', values: [] })
    connection.close()
    await expect(pending).rejects.toThrowError(/connection closed/)
    expect(connection.isClosed).toBe(true)
  })

  it('refuses calls after close and ignores emits', async () => {
    const pair = createLoopbackPair()
    const peer = new ScriptedBusPeer(pair.right, { guid: '1'.repeat(32), uniqueName: ':1.8' })
    const connection = await DbusConnection.open(pair.left, { uid: 0, hello: false })
    connection.close()
    await expect(
      connection.call('o.a', '/a', 'o.a.I', 'X', { signature: '', values: [] })
    ).rejects.toThrowError(/closed/)
    const receivedBefore = peer.received.length
    connection.emit({
      type: 'signal',
      flags: 0,
      path: '/a',
      interface: 'o.a.I',
      member: 'X',
      bodySignature: '',
      body: []
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(peer.received.length).toBe(receivedBefore)
  })
})

/** Resolve once `predicate` holds, ticking the event loop while waiting. */
async function tickUntil(predicate: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (predicate()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  expect(predicate()).toBe(true)
}
