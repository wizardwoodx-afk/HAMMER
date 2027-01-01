/**
 * SelfImpulse — a real D-Bus wire-protocol client, written from scratch.
 *
 * This is the transport foundation of the zero-screenshot OS-control engine
 * (`@main/a11y`): the Linux AT-SPI2 accessibility bridge speaks D-Bus to the
 * per-session accessibility bus, and Node ships no D-Bus client — so this
 * file implements the protocol itself, per the D-Bus specification
 * (dbus.freedesktop.org), using only Node builtins.
 *
 * What lives here:
 *
 * - **Type system**: a full signature parser (`parseDbusSignature`) covering
 *   every D-Bus type code — `y b n q i x t d s o g v h`, arrays `a…`,
 *   structs `(...)`, dict entries `{..}` — with the specification's
 *   alignment rules encoded once (basic types 1/2/4/8, strings 4, signatures
 *   1, variants/structs/dict-entries 8, arrays 4).
 * - **Marshalling** (`DbusWriter` / `marshalValue`): every type, both
 *   endiannesses ('l' little, 'B' big), including the array length semantics
 *   of the specification — the `uint32` length counts the element bytes
 *   starting at the first element's aligned position (the padding between
 *   the length and the first element is not counted), and alignment padding
 *   between elements is counted.
 * - **Demarshalling** (`DbusReader` / `demarshalValue`): bounded reads that
 *   refuse to walk past the end of a buffer, with strict validation of
 *   object paths, bus names, signatures, string contents (no interior NUL)
 *   and numeric ranges.
 * - **Messages** (`marshalMessage`, `demarshalMessage`, `DbusMessageReader`):
 *   the fixed 16-byte header (endianness, type, flags, protocol version 1,
 *   body length, serial), the `a(yv)` header-fields array (PATH, INTERFACE,
 *   MEMBER, ERROR_NAME, REPLY_SERIAL, DESTINATION, SENDER, SIGNATURE,
 *   UNIX_FDS), header padding to 8, and body marshalling per SIGNATURE.
 *   `DbusMessageReader` is the stream framer: it accumulates arbitrary
 *   chunks and yields complete messages.
 * - **SASL EXTERNAL**: the pre-binary handshake — the leading NUL byte,
 *   `AUTH EXTERNAL <hex-uid>`, `OK <guid>`, optional `NEGOTIATE_UNIX_FD` /
 *   `AGREE_UNIX_FD`, then `BEGIN`. Implemented as a pure state machine
 *   (`SaslExternalClient`) plus a transport-driven runner, so the exact
 *   wire bytes are unit-tested on every platform.
 * - **Transports**: `DbusTransport` interface with two real
 *   implementations — `SocketTransport` over `node:net` (unix and tcp) and
 *   `LoopbackTransport` (a paired in-memory duplex used by tests and by
 *   any in-process peer).
 * - **Connection** (`DbusConnection`): serial allocation, method-call /
 *   method-return / error matching by reply serial, signal dispatch, hosted
 *   method handlers (replies `UnknownMethod` otherwise), optional `Hello`
 *   on the session bus, and address parsing for
 *   `unix:path=…` / `unix:abstract=…` / `tcp:host=…,port=…`.
 *
 * File descriptor passing (`UNIX_FDS`) is parsed and represented in the
 * codec (the `h` type is an in-band `uint32` index), but the socket
 * transport never negotiates unix-fd capability: Node's `net` module cannot
 * send SCM_RIGHTS ancillary data. AT-SPI2 does not require fd passing, so
 * the client simply never advertises it.
 */

import { connect as netConnect, type Socket } from 'node:net'
import { SelfImpulseError } from '@shared/sovereign'

// ---------------------------------------------------------------------------
// Protocol constants
// ---------------------------------------------------------------------------

/** The wire endianness marker bytes: 'l' = little, 'B' = big. */
export type DbusEndian = 'l' | 'B'

/** The four D-Bus message types. */
export type DbusMessageType = 'method_call' | 'method_return' | 'error' | 'signal'

/** Message flag: the sender does not expect a reply. */
export const DBUS_FLAG_NO_REPLY = 0x01

/** Message flag: do not auto-start a service for the destination name. */
export const DBUS_FLAG_NO_AUTO_START = 0x02

/** The only D-Bus protocol version this client speaks. */
export const DBUS_PROTOCOL_VERSION = 1

/** Header field codes, per the specification. */
export const DBUS_FIELD_PATH = 1
export const DBUS_FIELD_INTERFACE = 2
export const DBUS_FIELD_MEMBER = 3
export const DBUS_FIELD_ERROR_NAME = 4
export const DBUS_FIELD_REPLY_SERIAL = 5
export const DBUS_FIELD_DESTINATION = 6
export const DBUS_FIELD_SENDER = 7
export const DBUS_FIELD_SIGNATURE = 8
export const DBUS_FIELD_UNIX_FDS = 9

/** Hard size caps a hostile or corrupt peer cannot push past. */
export const DBUS_MAX_MESSAGE_BYTES = 128 * 1024 * 1024

/** Maximum signature length on the wire (the `g` length byte is 8-bit). */
export const DBUS_MAX_SIGNATURE_BYTES = 255

/** Maximum type nesting depth accepted by the signature parser. */
export const DBUS_MAX_TYPE_DEPTH = 64

/** Alignment (bytes) of every basic type code, per the specification. */
const BASIC_ALIGNMENT: Readonly<Record<string, number>> = {
  y: 1, // BYTE
  b: 4, // BOOLEAN
  n: 2, // INT16
  q: 2, // UINT16
  i: 4, // INT32
  u: 4, // UINT32
  x: 8, // INT64
  t: 8, // UINT64
  d: 8, // DOUBLE
  s: 4, // STRING
  o: 4, // OBJECT_PATH
  g: 1, // SIGNATURE
  h: 4 // UNIX_FD
}

/** Arrays are aligned like their uint32 length field. */
const ARRAY_ALIGNMENT = 4

/** Structs, dict entries and variants all align to 8. */
const STRUCT_ALIGNMENT = 8

// ---------------------------------------------------------------------------
// Signature model
// ---------------------------------------------------------------------------

/** A basic type code. */
export type DbusBasicCode = 'y' | 'b' | 'n' | 'q' | 'i' | 'u' | 'x' | 't' | 'd' | 's' | 'o' | 'g' | 'h'

/** A parsed type descriptor. */
export type DbusType =
  | { kind: 'basic'; code: DbusBasicCode }
  | { kind: 'variant' }
  | { kind: 'array'; element: DbusType }
  | { kind: 'struct'; fields: DbusType[] }
  | { kind: 'dictentry'; key: DbusType; value: DbusType }

/** True when `c` is one of the basic type codes. */
function isBasicCode(c: string): c is DbusBasicCode {
  return Object.prototype.hasOwnProperty.call(BASIC_ALIGNMENT, c)
}

/** Alignment in bytes of a parsed type. */
export function dbusTypeAlignment(type: DbusType): number {
  switch (type.kind) {
    case 'basic':
      return BASIC_ALIGNMENT[type.code]
    case 'variant':
      return STRUCT_ALIGNMENT
    case 'array':
      return ARRAY_ALIGNMENT
    case 'struct':
    case 'dictentry':
      return STRUCT_ALIGNMENT
  }
}

/** A cursor over signature text used by the recursive parser. */
class SignatureCursor {
  pos = 0

  constructor(readonly text: string) {}

  peek(): string | null {
    return this.pos < this.text.length ? this.text[this.pos] : null
  }

  next(): string | null {
    return this.pos < this.text.length ? this.text[this.pos++] : null
  }

  get exhausted(): boolean {
    return this.pos >= this.text.length
  }
}

/** Parse one complete type starting at the cursor; throws on malformed input. */
function parseOneType(cur: SignatureCursor, depth: number): DbusType {
  if (depth > DBUS_MAX_TYPE_DEPTH) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus signature nests too deep')
  }
  const code = cur.next()
  if (code === null) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus signature ended mid-type')
  }
  if (isBasicCode(code)) {
    return { kind: 'basic', code }
  }
  switch (code) {
    case 'v':
      return { kind: 'variant' }
    case 'a': {
      const element = parseOneType(cur, depth + 1)
      return { kind: 'array', element }
    }
    case '(': {
      const fields: DbusType[] = []
      while (true) {
        const c = cur.peek()
        if (c === null) {
          throw new SelfImpulseError('INVALID_INPUT', 'dbus signature has an unterminated struct')
        }
        if (c === ')') {
          cur.next()
          break
        }
        fields.push(parseOneType(cur, depth + 1))
      }
      if (fields.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus struct must have at least one field')
      }
      return { kind: 'struct', fields }
    }
    case '{': {
      const key = parseOneType(cur, depth + 1)
      const value = parseOneType(cur, depth + 1)
      const close = cur.next()
      if (close !== '}') {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus dict entry must have exactly two types')
      }
      // 'v' (variant) parses as kind 'variant', never 'basic' — the kind
      // check alone rejects it as a dict-entry key, per the D-Bus spec.
      if (key.kind !== 'basic') {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus dict entry key must be a basic type')
      }
      return { kind: 'dictentry', key, value }
    }
    default:
      throw new SelfImpulseError('INVALID_INPUT', `unknown dbus type code '${code}'`)
  }
}

const SIGNATURE_CACHE = new Map<string, DbusType[]>()

/**
 * Parse a type signature into its sequence of complete types (a signature is
 * zero or more complete types; a message body maps to that sequence).
 * Results are cached: signatures repeat heavily within a session.
 */
export function parseDbusSignature(signature: string): DbusType[] {
  if (signature.length > DBUS_MAX_SIGNATURE_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus signature exceeds 255 bytes')
  }
  const cached = SIGNATURE_CACHE.get(signature)
  if (cached !== undefined) return cached
  const cur = new SignatureCursor(signature)
  const types: DbusType[] = []
  while (!cur.exhausted) {
    types.push(parseOneType(cur, 0))
  }
  SIGNATURE_CACHE.set(signature, types)
  return types
}

/** Re-serialize a parsed type back to its signature text. */
export function dbusTypeToSignature(type: DbusType): string {
  switch (type.kind) {
    case 'basic':
      return type.code
    case 'variant':
      return 'v'
    case 'array':
      return `a${dbusTypeToSignature(type.element)}`
    case 'struct':
      return `(${type.fields.map(dbusTypeToSignature).join('')})`
    case 'dictentry':
      return `{${dbusTypeToSignature(type.key)}${dbusTypeToSignature(type.value)}}`
  }
}

// ---------------------------------------------------------------------------
// Value model + validation helpers
// ---------------------------------------------------------------------------

/** A D-Bus variant: its signature plus the value marshalled per that signature. */
export interface DbusVariant {
  signature: string
  value: DbusValue
}

/**
 * The JavaScript representation of a D-Bus value: numbers for most basics,
 * `bigint` for the 64-bit codes `x`/`t`, booleans, strings, variants, and
 * arrays (used for both `a…` arrays, structs — one element per field — and
 * dict entries as a two-element `[key, value]` array).
 */
export type DbusValue = number | bigint | boolean | string | DbusVariant | DbusValue[]

/** Validate an object path per the specification and return it unchanged. */
export function assertDbusObjectPath(path: string): string {
  if (path.length === 0 || path.length > 255 || path.includes('\0')) {
    throw new SelfImpulseError('INVALID_INPUT', `invalid dbus object path '${path}'`)
  }
  if (path === '/') return path
  if (!path.startsWith('/')) {
    throw new SelfImpulseError('INVALID_INPUT', `dbus object path must start with '/': '${path}'`)
  }
  for (const segment of path.slice(1).split('/')) {
    if (segment.length === 0 || !/^[A-Za-z0-9_]+$/.test(segment)) {
      throw new SelfImpulseError('INVALID_INPUT', `invalid dbus object path '${path}'`)
    }
  }
  return path
}

/** Validate a bus name (well-known or unique) per the specification. */
export function assertDbusBusName(name: string): string {
  if (name.length === 0 || name.length > 255 || name.includes('\0')) {
    throw new SelfImpulseError('INVALID_INPUT', `invalid dbus bus name '${name}'`)
  }
  const unique = name.startsWith(':')
  const body = unique ? name.slice(1) : name
  if (body.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus bus name is empty')
  }
  for (const seg of body.split('.')) {
    if (seg.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `invalid dbus bus name '${name}'`)
    }
    if (unique) {
      // unique-name elements may start with a digit
      if (!/^[A-Za-z0-9_-]+$/.test(seg)) {
        throw new SelfImpulseError('INVALID_INPUT', `invalid dbus bus name '${name}'`)
      }
    } else if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(seg)) {
      throw new SelfImpulseError('INVALID_INPUT', `invalid dbus bus name '${name}'`)
    }
  }
  return name
}

/** Validate an interface name (same shape rules as well-known bus names). */
export function assertDbusInterfaceName(name: string): string {
  if (name.startsWith(':') || !name.includes('.')) {
    throw new SelfImpulseError('INVALID_INPUT', `invalid dbus interface name '${name}'`)
  }
  return assertDbusBusName(name)
}

// ---------------------------------------------------------------------------
// Marshalling
// ---------------------------------------------------------------------------

/** Growable byte sink that enforces D-Bus alignment rules while appending. */
export class DbusWriter {
  private buf: Buffer
  private len = 0

  /** Create a writer with an initial capacity. */
  constructor(initialCapacity = 256) {
    this.buf = Buffer.alloc(Math.max(16, initialCapacity))
  }

  /** Current byte length of what has been written. */
  get length(): number {
    return this.len
  }

  /** Pad with zero bytes until the length is a multiple of `alignment`. */
  align(alignment: number): void {
    const rem = this.len % alignment
    if (rem !== 0) this.appendZeroBytes(alignment - rem)
  }

  /** Append a single byte. */
  writeByte(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new SelfImpulseError('INVALID_INPUT', `dbus byte out of range: ${value}`)
    }
    this.reserve(1)
    this.buf.writeUInt8(value, this.len)
    this.len += 1
  }

  /** Append a BOOLEAN (uint32 0/1). */
  writeBoolean(value: boolean, endian: DbusEndian): void {
    this.align(4)
    this.reserve(4)
    if (endian === 'l') this.buf.writeUInt32LE(value ? 1 : 0, this.len)
    else this.buf.writeUInt32BE(value ? 1 : 0, this.len)
    this.len += 4
  }

  /** Append INT16. */
  writeInt16(value: number, endian: DbusEndian): void {
    this.writeInt(value, 2, -0x8000, 0x7fff, (v, o) =>
      endian === 'l' ? this.buf.writeInt16LE(v, o) : this.buf.writeInt16BE(v, o)
    )
  }

  /** Append UINT16. */
  writeUint16(value: number, endian: DbusEndian): void {
    this.writeInt(value, 2, 0, 0xffff, (v, o) =>
      endian === 'l' ? this.buf.writeUInt16LE(v, o) : this.buf.writeUInt16BE(v, o)
    )
  }

  /** Append INT32. */
  writeInt32(value: number, endian: DbusEndian): void {
    this.writeInt(value, 4, -0x80000000, 0x7fffffff, (v, o) =>
      endian === 'l' ? this.buf.writeInt32LE(v, o) : this.buf.writeInt32BE(v, o)
    )
  }

  /** Append UINT32. */
  writeUint32(value: number, endian: DbusEndian): void {
    this.writeInt(value, 4, 0, 0xffffffff, (v, o) =>
      endian === 'l' ? this.buf.writeUInt32LE(v, o) : this.buf.writeUInt32BE(v, o)
    )
  }

  /** Append INT64 (bigint). */
  writeInt64(value: bigint, endian: DbusEndian): void {
    this.writeBig(value, -9223372036854775808n, 9223372036854775807n, (v, o) =>
      endian === 'l' ? this.buf.writeBigInt64LE(v, o) : this.buf.writeBigInt64BE(v, o)
    )
  }

  /** Append UINT64 (bigint). */
  writeUint64(value: bigint, endian: DbusEndian): void {
    this.writeBig(value, 0n, 18446744073709551615n, (v, o) =>
      endian === 'l' ? this.buf.writeBigUInt64LE(v, o) : this.buf.writeBigUInt64BE(v, o)
    )
  }

  /** Append DOUBLE. */
  writeDouble(value: number, endian: DbusEndian): void {
    if (!Number.isFinite(value)) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus DOUBLE must be finite')
    }
    this.align(8)
    this.reserve(8)
    if (endian === 'l') this.buf.writeDoubleLE(value, this.len)
    else this.buf.writeDoubleBE(value, this.len)
    this.len += 8
  }

  /** Append a STRING / OBJECT_PATH body: uint32 byte-length, utf8 bytes, NUL. */
  writeText(value: string, endian: DbusEndian, kind: 's' | 'o'): void {
    if (kind === 'o') assertDbusObjectPath(value)
    const bytes = Buffer.from(value, 'utf8')
    if (bytes.length > 0x3fffffff) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus string exceeds the wire limit')
    }
    this.align(4)
    this.writeUint32(bytes.length, endian)
    this.reserve(bytes.length + 1)
    bytes.copy(this.buf, this.len)
    this.len += bytes.length
    this.buf.writeUInt8(0, this.len)
    this.len += 1
  }

  /** Append a SIGNATURE body: length byte, signature bytes, NUL. */
  writeSignatureText(value: string): void {
    const bytes = Buffer.from(value, 'ascii')
    if (bytes.length === 0 || bytes.length > DBUS_MAX_SIGNATURE_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus signature length out of range')
    }
    // Validate the signature is well-formed before putting it on the wire.
    parseDbusSignature(value)
    this.writeByte(bytes.length)
    this.reserve(bytes.length + 1)
    bytes.copy(this.buf, this.len)
    this.len += bytes.length
    this.buf.writeUInt8(0, this.len)
    this.len += 1
  }

  /** Patch a previously written uint32 (used to back-fill array lengths). */
  patchUint32(offset: number, value: number, endian: DbusEndian): void {
    if (offset + 4 > this.len) {
      throw new SelfImpulseError('INTERNAL', 'dbus patch offset outside the written region')
    }
    if (endian === 'l') this.buf.writeUInt32LE(value, offset)
    else this.buf.writeUInt32BE(value, offset)
  }

  /** The written bytes as a Buffer snapshot. */
  toBuffer(): Buffer {
    return this.buf.subarray(0, this.len)
  }

  private reserve(extra: number): void {
    if (this.len + extra > this.buf.length) {
      let cap = this.buf.length * 2
      while (cap < this.len + extra) cap *= 2
      const next = Buffer.alloc(cap)
      this.buf.copy(next, 0, 0, this.len)
      this.buf = next
    }
  }

  private appendZeroBytes(count: number): void {
    this.reserve(count)
    this.len += count
  }

  private writeInt(
    value: number,
    width: number,
    min: number,
    max: number,
    put: (v: number, o: number) => void
  ): void {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new SelfImpulseError('INVALID_INPUT', `dbus integer out of range: ${value}`)
    }
    this.align(width)
    this.reserve(width)
    put(value, this.len)
    this.len += width
  }

  private writeBig(value: bigint, min: bigint, max: bigint, put: (v: bigint, o: number) => void): void {
    if (typeof value !== 'bigint' || value < min || value > max) {
      throw new SelfImpulseError('INVALID_INPUT', `dbus 64-bit integer out of range: ${String(value)}`)
    }
    this.align(8)
    this.reserve(8)
    put(value, this.len)
    this.len += 8
  }
}

/** Marshal a single value for one complete type. */
function marshalType(type: DbusType, value: unknown, w: DbusWriter, endian: DbusEndian): void {
  switch (type.kind) {
    case 'basic':
      return marshalBasic(type.code, value, w, endian)
    case 'variant': {
      const variant = value as DbusVariant
      if (typeof variant !== 'object' || variant === null || typeof variant.signature !== 'string') {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus variant requires { signature, value }')
      }
      w.align(STRUCT_ALIGNMENT)
      const types = parseDbusSignature(variant.signature)
      if (types.length !== 1) {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus variant signature must be one complete type')
      }
      w.writeSignatureText(variant.signature)
      return marshalType(types[0], variant.value, w, endian)
    }
    case 'array':
      return marshalArray(type, value, w, endian)
    case 'struct': {
      const items = value as unknown[]
      if (!Array.isArray(items) || items.length !== type.fields.length) {
        throw new SelfImpulseError('INVALID_INPUT', `dbus struct expects ${type.fields.length} fields`)
      }
      w.align(STRUCT_ALIGNMENT)
      for (let i = 0; i < type.fields.length; i++) {
        marshalType(type.fields[i], items[i], w, endian)
      }
      return
    }
    case 'dictentry': {
      const pair = value as unknown[]
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus dict entry expects [key, value]')
      }
      w.align(STRUCT_ALIGNMENT)
      marshalType(type.key, pair[0], w, endian)
      marshalType(type.value, pair[1], w, endian)
      return
    }
  }
}

/** Marshal an `a…` array: length counts bytes from the first aligned element. */
function marshalArray(
  type: { kind: 'array'; element: DbusType },
  value: unknown,
  w: DbusWriter,
  endian: DbusEndian
): void {
  const items = value as unknown[]
  if (!Array.isArray(items)) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus array value must be a JS array')
  }
  w.align(ARRAY_ALIGNMENT)
  const lengthPos = w.length
  w.writeUint32(0, endian) // placeholder, patched below
  w.align(dbusTypeAlignment(type.element))
  const elementStart = w.length
  for (const item of items) {
    marshalType(type.element, item, w, endian)
  }
  w.patchUint32(lengthPos, w.length - elementStart, endian)
}

/** Marshal a basic value with strict type checks. */
function marshalBasic(code: DbusBasicCode, value: unknown, w: DbusWriter, endian: DbusEndian): void {
  switch (code) {
    case 'y':
      return w.writeByte(value as number)
    case 'b':
      if (typeof value !== 'boolean') {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus BOOLEAN must be a JS boolean')
      }
      return w.writeBoolean(value, endian)
    case 'n':
      return w.writeInt16(value as number, endian)
    case 'q':
      return w.writeUint16(value as number, endian)
    case 'i':
      return w.writeInt32(value as number, endian)
    case 'u':
    case 'h':
      return w.writeUint32(value as number, endian)
    case 'x':
      return w.writeInt64(value as bigint, endian)
    case 't':
      return w.writeUint64(value as bigint, endian)
    case 'd':
      return w.writeDouble(value as number, endian)
    case 's':
      if (typeof value !== 'string' || value.includes('\0')) {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus STRING must be a string without NUL')
      }
      return w.writeText(value, endian, 's')
    case 'o':
      if (typeof value !== 'string') {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus OBJECT_PATH must be a string')
      }
      return w.writeText(value, endian, 'o')
    case 'g':
      if (typeof value !== 'string') {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus SIGNATURE must be a string')
      }
      return w.writeSignatureText(value)
  }
}

/**
 * Marshal `value` against `signature` (exactly one complete type) and
 * return the bytes.
 */
export function marshalValue(signature: string, value: unknown, endian: DbusEndian): Buffer {
  const types = parseDbusSignature(signature)
  if (types.length !== 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'marshalValue expects exactly one complete type')
  }
  const w = new DbusWriter()
  marshalType(types[0], value, w, endian)
  return w.toBuffer()
}

/**
 * Marshal a sequence of values (a message body): each element of `values`
 * matches the corresponding complete type of `signature`.
 */
export function marshalValues(signature: string, values: unknown[], endian: DbusEndian): Buffer {
  const types = parseDbusSignature(signature)
  if (values.length !== types.length) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `dbus body has ${values.length} values for signature '${signature}' (${types.length} types)`
    )
  }
  const w = new DbusWriter()
  for (let i = 0; i < types.length; i++) {
    marshalType(types[i], values[i], w, endian)
  }
  return w.toBuffer()
}

// ---------------------------------------------------------------------------
// Demarshalling
// ---------------------------------------------------------------------------

/** Bounded cursor that decodes D-Bus wire bytes for one message. */
export class DbusReader {
  private pos = 0

  /** Create a reader over `bytes`. */
  constructor(
    private readonly bytes: Buffer,
    readonly endian: DbusEndian
  ) {}

  /** Absolute offset of the reader. */
  get offset(): number {
    return this.pos
  }

  /** Bytes remaining until the end of the buffer. */
  get remaining(): number {
    return this.bytes.length - this.pos
  }

  /** Pad until the offset is a multiple of `alignment`. */
  align(alignment: number): void {
    const rem = this.pos % alignment
    if (rem !== 0) this.skip(alignment - rem)
  }

  /** Skip `count` bytes, refusing to walk past the buffer end. */
  skip(count: number): void {
    if (count < 0 || this.pos + count > this.bytes.length) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus demarshal ran past the end of the buffer')
    }
    this.pos += count
  }

  /** Read a byte. */
  readByte(): number {
    this.check(1)
    const v = this.bytes.readUInt8(this.pos)
    this.pos += 1
    return v
  }

  /** Read a BOOLEAN (uint32 0/1, strict). */
  readBoolean(): boolean {
    const raw = this.readUint32()
    if (raw !== 0 && raw !== 1) {
      throw new SelfImpulseError('INVALID_INPUT', `dbus BOOLEAN wire value must be 0/1, got ${raw}`)
    }
    return raw === 1
  }

  /** Read INT16. */
  readInt16(): number {
    this.align(2)
    this.check(2)
    const v = this.endian === 'l' ? this.bytes.readInt16LE(this.pos) : this.bytes.readInt16BE(this.pos)
    this.pos += 2
    return v
  }

  /** Read UINT16. */
  readUint16(): number {
    this.align(2)
    this.check(2)
    const v = this.endian === 'l' ? this.bytes.readUInt16LE(this.pos) : this.bytes.readUInt16BE(this.pos)
    this.pos += 2
    return v
  }

  /** Read INT32. */
  readInt32(): number {
    this.align(4)
    this.check(4)
    const v = this.endian === 'l' ? this.bytes.readInt32LE(this.pos) : this.bytes.readInt32BE(this.pos)
    this.pos += 4
    return v
  }

  /** Read UINT32. */
  readUint32(): number {
    this.align(4)
    this.check(4)
    const v = this.endian === 'l' ? this.bytes.readUInt32LE(this.pos) : this.bytes.readUInt32BE(this.pos)
    this.pos += 4
    return v
  }

  /** Read INT64 as bigint. */
  readInt64(): bigint {
    this.align(8)
    this.check(8)
    const v = this.endian === 'l' ? this.bytes.readBigInt64LE(this.pos) : this.bytes.readBigInt64BE(this.pos)
    this.pos += 8
    return v
  }

  /** Read UINT64 as bigint. */
  readUint64(): bigint {
    this.align(8)
    this.check(8)
    const v =
      this.endian === 'l' ? this.bytes.readBigUInt64LE(this.pos) : this.bytes.readBigUInt64BE(this.pos)
    this.pos += 8
    return v
  }

  /** Read DOUBLE. */
  readDouble(): number {
    this.align(8)
    this.check(8)
    const v = this.endian === 'l' ? this.bytes.readDoubleLE(this.pos) : this.bytes.readDoubleBE(this.pos)
    this.pos += 8
    return v
  }

  /** Read a STRING (validates the trailing NUL). */
  readString(): string {
    const len = this.readUint32()
    this.check(len + 1)
    const v = this.bytes.toString('utf8', this.pos, this.pos + len)
    if (this.bytes.readUInt8(this.pos + len) !== 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus STRING is not NUL-terminated')
    }
    this.pos += len + 1
    return v
  }

  /** Read an OBJECT_PATH (validates the path form). */
  readObjectPath(): string {
    return assertDbusObjectPath(this.readString())
  }

  /** Read a SIGNATURE. */
  readSignatureText(): string {
    const len = this.readByte()
    this.check(len + 1)
    const v = this.bytes.toString('ascii', this.pos, this.pos + len)
    if (this.bytes.readUInt8(this.pos + len) !== 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus SIGNATURE is not NUL-terminated')
    }
    this.pos += len + 1
    parseDbusSignature(v)
    return v
  }

  private check(need: number): void {
    if (need < 0 || this.pos + need > this.bytes.length) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus demarshal ran past the end of the buffer')
    }
  }
}

/** Demarshal one complete type. */
function demarshalType(type: DbusType, r: DbusReader): DbusValue {
  switch (type.kind) {
    case 'basic':
      return demarshalBasic(type.code, r)
    case 'variant': {
      r.align(STRUCT_ALIGNMENT)
      const signature = r.readSignatureText()
      const types = parseDbusSignature(signature)
      if (types.length !== 1) {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus variant signature must be one complete type')
      }
      const value = demarshalType(types[0], r)
      return { signature, value }
    }
    case 'array':
      return demarshalArray(type, r)
    case 'struct': {
      r.align(STRUCT_ALIGNMENT)
      const values: DbusValue[] = []
      for (const field of type.fields) {
        values.push(demarshalType(field, r))
      }
      return values
    }
    case 'dictentry': {
      r.align(STRUCT_ALIGNMENT)
      const key = demarshalType(type.key, r)
      const value = demarshalType(type.value, r)
      return [key, value]
    }
  }
}

/** Demarshal an array: the length counts bytes from the aligned element start. */
function demarshalArray(type: { kind: 'array'; element: DbusType }, r: DbusReader): DbusValue {
  const length = r.readUint32()
  if (length > DBUS_MAX_MESSAGE_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus array length exceeds the protocol maximum')
  }
  r.align(dbusTypeAlignment(type.element))
  const end = r.offset + length
  if (length > r.remaining) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus array runs past the end of the buffer')
  }
  const items: DbusValue[] = []
  while (r.offset < end) {
    items.push(demarshalType(type.element, r))
    if (r.offset > end) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus array element crossed the array boundary')
    }
  }
  if (r.offset !== end) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus array did not fill its declared length')
  }
  return items
}

/** Demarshal a basic value. */
function demarshalBasic(code: DbusBasicCode, r: DbusReader): DbusValue {
  switch (code) {
    case 'y':
      return r.readByte()
    case 'b':
      return r.readBoolean()
    case 'n':
      return r.readInt16()
    case 'q':
      return r.readUint16()
    case 'i':
      return r.readInt32()
    case 'u':
      return r.readUint32()
    case 'x':
      return r.readInt64()
    case 't':
      return r.readUint64()
    case 'd':
      return r.readDouble()
    case 's':
      return r.readString()
    case 'o':
      return r.readObjectPath()
    case 'g':
      return r.readSignatureText()
    case 'h':
      return r.readUint32()
  }
}

/**
 * Demarshal one value for `signature` (a single complete type) from the
 * front of `bytes`.
 */
export function demarshalValue(signature: string, bytes: Buffer, endian: DbusEndian): DbusValue {
  const types = parseDbusSignature(signature)
  if (types.length !== 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'demarshalValue expects exactly one complete type')
  }
  const r = new DbusReader(bytes, endian)
  return demarshalType(types[0], r)
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** A complete D-Bus message, before/after wire form. */
export interface DbusMessage {
  /** Message type. */
  type: DbusMessageType
  /** Flag bits (see `DBUS_FLAG_*`). */
  flags: number
  /** Sender-assigned serial (nonzero). */
  serial: number
  /** OBJECT_PATH, for method calls and signals. */
  path?: string
  /** Interface, for method calls and signals. */
  interface?: string
  /** Member name, for method calls and signals. */
  member?: string
  /** ERROR_NAME, for error returns. */
  errorName?: string
  /** REPLY_SERIAL, for returns and errors. */
  replySerial?: number
  /** DESTINATION bus name. */
  destination?: string
  /** SENDER bus name, filled in by the bus daemon. */
  sender?: string
  /** SIGNATURE of the body ('' when there is no body). */
  bodySignature: string
  /** Body values, one per complete type of `bodySignature`. */
  body: DbusValue[]
  /** UNIX_FDS count, parsed but unused (see the file header). */
  unixFds?: number
}

const MESSAGE_TYPE_BY_CODE: Readonly<Record<number, DbusMessageType>> = {
  1: 'method_call',
  2: 'method_return',
  3: 'error',
  4: 'signal'
}

const MESSAGE_CODE_BY_TYPE: Readonly<Record<DbusMessageType, number>> = {
  method_call: 1,
  method_return: 2,
  error: 3,
  signal: 4
}

/** Value signature of each header field code. */
const FIELD_SIGNATURES: Readonly<Record<number, 'o' | 's' | 'u' | 'g'>> = {
  [DBUS_FIELD_PATH]: 'o',
  [DBUS_FIELD_INTERFACE]: 's',
  [DBUS_FIELD_MEMBER]: 's',
  [DBUS_FIELD_ERROR_NAME]: 's',
  [DBUS_FIELD_REPLY_SERIAL]: 'u',
  [DBUS_FIELD_DESTINATION]: 's',
  [DBUS_FIELD_SENDER]: 's',
  [DBUS_FIELD_SIGNATURE]: 'g',
  [DBUS_FIELD_UNIX_FDS]: 'u'
}

/** Round `value` up to the next multiple of `alignment`. */
function alignUp(value: number, alignment: number): number {
  const rem = value % alignment
  return rem === 0 ? value : value + alignment - rem
}

/** Total wire size of a message whose fixed header starts at `bytes[0]`. */
export function dbusMessageWireSize(bytes: Buffer): number {
  if (bytes.length < 16) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus message shorter than the fixed header')
  }
  const endian = bytes.readUInt8(0)
  if (endian !== 0x6c && endian !== 0x42) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `invalid dbus endianness byte 0x${endian.toString(16)}`
    )
  }
  const little = endian === 0x6c
  const arrayLen = little ? bytes.readUInt32LE(12) : bytes.readUInt32BE(12)
  const bodyLen = little ? bytes.readUInt32LE(4) : bytes.readUInt32BE(4)
  // The 16-byte fixed header already contains the header-fields array's
  // uint32 length at offset 12; the array's element data starts at 16 (16 is
  // 8-aligned, so the first (yv) struct needs no further padding). The array
  // length counts element bytes from offset 16, and the header ends at the
  // next 8-byte boundary.
  const headerEnd = alignUp(16 + arrayLen, STRUCT_ALIGNMENT)
  return headerEnd + bodyLen
}

/**
 * Marshal a complete message. `message.serial` must already be assigned by
 * the sender (the connection allocates serials itself).
 */
export function marshalMessage(message: DbusMessage, endian: DbusEndian): Buffer {
  if (!Number.isInteger(message.serial) || message.serial <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus message serial must be a positive integer')
  }
  if (message.bodySignature.length > DBUS_MAX_SIGNATURE_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus body signature exceeds 255 bytes')
  }
  const body =
    message.bodySignature.length === 0
      ? Buffer.alloc(0)
      : marshalValues(message.bodySignature, message.body, endian)
  if (body.length > 0x3fffffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus message body exceeds the protocol maximum')
  }

  const header = new DbusWriter(128)
  // fixed header
  header.writeByte(endian === 'l' ? 0x6c : 0x42)
  header.writeByte(MESSAGE_CODE_BY_TYPE[message.type])
  header.writeByte(message.flags & 0xff)
  header.writeByte(DBUS_PROTOCOL_VERSION)
  header.writeUint32(body.length, endian)
  header.writeUint32(message.serial, endian)
  // header fields array (a(yv)); elements are 8-aligned structs
  header.writeUint32(0, endian) // placeholder for the array length
  header.align(STRUCT_ALIGNMENT)
  const arrayStart = header.length

  const fields: Array<{ code: number; value: unknown }> = []
  if (message.path !== undefined) {
    fields.push({ code: DBUS_FIELD_PATH, value: message.path })
  }
  if (message.interface !== undefined) {
    fields.push({ code: DBUS_FIELD_INTERFACE, value: assertDbusInterfaceName(message.interface) })
  }
  if (message.member !== undefined) {
    fields.push({ code: DBUS_FIELD_MEMBER, value: message.member })
  }
  if (message.errorName !== undefined) {
    fields.push({ code: DBUS_FIELD_ERROR_NAME, value: message.errorName })
  }
  if (message.replySerial !== undefined) {
    fields.push({ code: DBUS_FIELD_REPLY_SERIAL, value: message.replySerial })
  }
  if (message.destination !== undefined) {
    fields.push({ code: DBUS_FIELD_DESTINATION, value: assertDbusBusName(message.destination) })
  }
  if (message.sender !== undefined) {
    fields.push({ code: DBUS_FIELD_SENDER, value: assertDbusBusName(message.sender) })
  }
  if (message.bodySignature.length > 0) {
    fields.push({ code: DBUS_FIELD_SIGNATURE, value: message.bodySignature })
  }
  if (message.unixFds !== undefined && message.unixFds > 0) {
    fields.push({ code: DBUS_FIELD_UNIX_FDS, value: message.unixFds })
  }
  fields.sort((a, b) => a.code - b.code)

  for (const field of fields) {
    const sig = FIELD_SIGNATURES[field.code]
    if (sig === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', `unknown dbus header field code ${field.code}`)
    }
    // Each field is one (yv) struct: byte code, then an 8-aligned variant
    // whose signature is fixed by the field code.
    header.align(STRUCT_ALIGNMENT)
    header.writeByte(field.code)
    marshalType(
      { kind: 'variant' },
      { signature: sig, value: field.value },
      header,
      endian
    )
  }
  header.patchUint32(12, header.length - arrayStart, endian)
  header.align(STRUCT_ALIGNMENT)

  return Buffer.concat([header.toBuffer(), body])
}

/**
 * Demarshal exactly one message from the front of `bytes`. Returns the
 * message and the offset just past its last byte.
 */
export function demarshalMessage(bytes: Buffer, offset = 0): { message: DbusMessage; end: number } {
  if (bytes.length - offset < 16) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus message shorter than the fixed header')
  }
  const endianByte = bytes.readUInt8(offset)
  if (endianByte !== 0x6c && endianByte !== 0x42) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `invalid dbus endianness byte 0x${endianByte.toString(16)}`
    )
  }
  const endian: DbusEndian = endianByte === 0x6c ? 'l' : 'B'
  const typeCode = bytes.readUInt8(offset + 1)
  const type = MESSAGE_TYPE_BY_CODE[typeCode]
  if (type === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', `unknown dbus message type ${typeCode}`)
  }
  const version = bytes.readUInt8(offset + 3)
  if (version !== DBUS_PROTOCOL_VERSION) {
    throw new SelfImpulseError('INVALID_INPUT', `unsupported dbus protocol version ${version}`)
  }
  const total = dbusMessageWireSize(bytes.subarray(offset))
  if (offset + total > bytes.length) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus message runs past the end of the buffer')
  }
  const r = new DbusReader(bytes.subarray(offset, offset + total), endian)
  r.skip(12)

  const message: DbusMessage = {
    type,
    flags: bytes.readUInt8(offset + 2),
    serial: endian === 'l' ? bytes.readUInt32LE(offset + 8) : bytes.readUInt32BE(offset + 8),
    bodySignature: '',
    body: []
  }
  // The header-fields array length occupies offset 12..15 of the fixed
  // header; its element data starts at 16 (already 8-aligned).
  const arrayLen = r.readUint32()
  r.align(STRUCT_ALIGNMENT)
  const arrayEnd = r.offset + arrayLen

  while (r.offset < arrayEnd) {
    r.align(STRUCT_ALIGNMENT)
    const code = r.readByte()
    // The field is one (yv) struct: the variant value aligns to 8, exactly
    // as marshalMessage pads before writing the variant's signature.
    r.align(STRUCT_ALIGNMENT)
    const fieldSignature = r.readSignatureText() // the variant's signature
    const expected = FIELD_SIGNATURES[code]
    if (expected === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', `unknown dbus header field code ${code}`)
    }
    if (fieldSignature !== expected) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `dbus header field ${code} must have signature '${expected}', got '${fieldSignature}'`
      )
    }
    const value = demarshalBasic(expected, r)
    switch (code) {
      case DBUS_FIELD_PATH:
        message.path = value as string
        break
      case DBUS_FIELD_INTERFACE:
        message.interface = value as string
        break
      case DBUS_FIELD_MEMBER:
        message.member = value as string
        break
      case DBUS_FIELD_ERROR_NAME:
        message.errorName = value as string
        break
      case DBUS_FIELD_REPLY_SERIAL:
        message.replySerial = value as number
        break
      case DBUS_FIELD_DESTINATION:
        message.destination = value as string
        break
      case DBUS_FIELD_SENDER:
        message.sender = value as string
        break
      case DBUS_FIELD_SIGNATURE:
        message.bodySignature = value as string
        break
      case DBUS_FIELD_UNIX_FDS:
        message.unixFds = value as number
        break
      default:
        break
    }
  }
  if (r.offset !== arrayEnd) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus header field array length mismatch')
  }
  if ((type === 'method_call' || type === 'signal') && message.path === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', `dbus ${type} requires the PATH header field`)
  }
  if (type === 'method_call' && (message.member === undefined || message.interface === undefined)) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus method_call requires INTERFACE and MEMBER')
  }
  if (type === 'signal' && (message.member === undefined || message.interface === undefined)) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus signal requires INTERFACE and MEMBER')
  }
  if (type === 'method_return' && message.replySerial === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus method_return requires REPLY_SERIAL')
  }
  if (type === 'error' && (message.replySerial === undefined || message.errorName === undefined)) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus error return requires ERROR_NAME and REPLY_SERIAL')
  }

  r.align(STRUCT_ALIGNMENT)
  if (message.bodySignature.length > 0) {
    const types = parseDbusSignature(message.bodySignature)
    for (const t of types) {
      message.body.push(demarshalType(t, r))
    }
  }
  return { message, end: offset + total }
}

/**
 * Stream framer: feed it arbitrary chunks, receive every complete message.
 * Holds back partial tails until their remaining bytes arrive.
 */
export class DbusMessageReader {
  private buf: Buffer = Buffer.alloc(0)

  /** Feed a received chunk; returns every message that became complete. */
  push(chunk: Uint8Array): DbusMessage[] {
    if (chunk.length > 0) {
      this.buf =
        this.buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buf, Buffer.from(chunk)])
    }
    if (this.buf.length > DBUS_MAX_MESSAGE_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', 'dbus peer exceeded the maximum message size')
    }
    const messages: DbusMessage[] = []
    while (this.buf.length >= 16) {
      const total = dbusMessageWireSize(this.buf)
      if (total > DBUS_MAX_MESSAGE_BYTES) {
        throw new SelfImpulseError('INVALID_INPUT', 'dbus peer exceeded the maximum message size')
      }
      if (this.buf.length < total) break
      const { message, end } = demarshalMessage(this.buf, 0)
      messages.push(message)
      this.buf = this.buf.subarray(end)
    }
    return messages
  }

  /** Bytes buffered but not yet forming a complete message. */
  get buffered(): number {
    return this.buf.length
  }
}

// ---------------------------------------------------------------------------
// SASL EXTERNAL handshake
// ---------------------------------------------------------------------------

/** What the client should do after the server sent an auth line. */
export type SaslStep =
  | { kind: 'send'; lines: string[] }
  | { kind: 'send-and-complete'; lines: string[]; guid: string }
  | { kind: 'complete'; guid: string }
  | { kind: 'failed'; reason: string; mechanisms?: string[] }

/** The byte the client must send before anything else (SO_PEERCRED trigger). */
export const DBUS_SASL_INITIAL_BYTE = 0x00

/** Hex-encode the decimal uid the EXTERNAL mechanism exchanges. */
export function dbusUidHex(uid: number): string {
  if (!Number.isInteger(uid) || uid < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'uid must be a non-negative integer')
  }
  return Buffer.from(String(uid), 'ascii').toString('hex')
}

/**
 * The client half of the SASL EXTERNAL handshake, as a pure state machine:
 * feed it server lines (`handleServerLine`), get back lines to send or a
 * completion/failure. Used by the connection over a real transport and by
 * the byte-exact unit tests.
 */
export class SaslExternalClient {
  private phase: 'sent-auth' | 'await-agree' | 'complete' | 'failed' = 'sent-auth'
  private readonly uidHex: string
  private guid = ''

  /** Create a client for `uid` (the process uid, decimal). */
  constructor(private readonly opts: { uid: number; negotiateUnixFds: boolean }) {
    this.uidHex = dbusUidHex(opts.uid)
  }

  /** The first line to send (without the trailing CRLF). */
  startLine(): string {
    return `AUTH EXTERNAL ${this.uidHex}`
  }

  /** Whether the handshake has finished (BEGIN sent, or failed). */
  get done(): boolean {
    return this.phase === 'complete' || this.phase === 'failed'
  }

  /** The guid the server sent with OK, once the handshake completed. */
  get receivedGuid(): string {
    return this.phase === 'complete' ? this.guid : ''
  }

  /** Process one server line (terminators stripped by the caller). */
  handleServerLine(line: string): SaslStep {
    if (this.phase === 'complete') {
      return { kind: 'failed', reason: `server sent '${line}' after the handshake completed` }
    }
    if (this.phase === 'failed') {
      return { kind: 'failed', reason: 'handshake already failed' }
    }
    if (line.startsWith('OK ')) {
      const guid = line.slice(3).trim()
      if (!/^[0-9a-fA-F]{32}$/.test(guid)) {
        this.phase = 'failed'
        return { kind: 'failed', reason: `server OK carried a malformed guid '${guid}'` }
      }
      this.guid = guid
      if (this.phase === 'sent-auth' && this.opts.negotiateUnixFds) {
        this.phase = 'await-agree'
        return { kind: 'send', lines: ['NEGOTIATE_UNIX_FD'] }
      }
      this.phase = 'complete'
      return { kind: 'send-and-complete', lines: ['BEGIN'], guid }
    }
    if (line === 'AGREE_UNIX_FD') {
      if (this.phase !== 'await-agree') {
        this.phase = 'failed'
        return { kind: 'failed', reason: 'AGREE_UNIX_FD without NEGOTIATE_UNIX_FD' }
      }
      this.phase = 'complete'
      return { kind: 'send-and-complete', lines: ['BEGIN'], guid: this.guid }
    }
    if (line.startsWith('REJECTED')) {
      this.phase = 'failed'
      const mechanisms = line
        .slice(8)
        .trim()
        .split(/\s+/)
        .filter((m) => m.length > 0)
      return {
        kind: 'failed',
        reason: `server rejected EXTERNAL (offered: ${mechanisms.join(', ') || 'none'})`,
        mechanisms
      }
    }
    if (line.startsWith('DATA')) {
      if (this.phase !== 'sent-auth') {
        this.phase = 'failed'
        return { kind: 'failed', reason: `unexpected DATA during ${this.phase}` }
      }
      return { kind: 'send', lines: [this.uidHex] }
    }
    if (line.startsWith('ERROR')) {
      this.phase = 'failed'
      return { kind: 'failed', reason: `server error: ${line.slice(5).trim()}` }
    }
    this.phase = 'failed'
    return { kind: 'failed', reason: `unrecognized server line '${line}'` }
  }
}

// ---------------------------------------------------------------------------
// Transports
// ---------------------------------------------------------------------------

/**
 * A bidirectional byte transport. `write` never awaits backpressure — the
 * unix socket transport buffers through Node's stream machinery.
 */
export interface DbusTransport {
  /** Send bytes to the peer. */
  write(data: Uint8Array): void
  /** Set the single data handler (replaces the previous one). */
  onData(handler: (chunk: Uint8Array) => void): void
  /** Set the single close handler (fires exactly once). */
  onClose(handler: (error: Error | null) => void): void
  /** Tear down the transport; the close handler fires with `null`. */
  close(): void
}

/**
 * In-memory paired transport: two endpoints wired directly to each other.
 * Writes on one endpoint are delivered to the peer's data handler
 * synchronously. Used by tests (and in-process peers) on every platform.
 */
export class LoopbackTransport implements DbusTransport {
  private dataHandler: ((chunk: Uint8Array) => void) | null = null
  private closeHandler: ((error: Error | null) => void) | null = null
  private peerRef: LoopbackTransport | null = null
  private closed = false

  /** Wire this endpoint to another one; called by {@link createLoopbackPair}. */
  pairWith(peer: LoopbackTransport): void {
    this.peerRef = peer
  }

  /** {@inheritDoc DbusTransport.write} */
  write(data: Uint8Array): void {
    if (this.closed) {
      throw new SelfImpulseError('TOOL_EXECUTION_FAILED', 'write on a closed loopback transport')
    }
    if (this.peerRef === null) {
      throw new SelfImpulseError('INTERNAL', 'loopback transport was never paired')
    }
    const peer = this.peerRef
    if (!peer.closed && peer.dataHandler !== null) peer.dataHandler(Buffer.from(data))
  }

  /** {@inheritDoc DbusTransport.onData} */
  onData(handler: (chunk: Uint8Array) => void): void {
    this.dataHandler = handler
  }

  /** {@inheritDoc DbusTransport.onClose} */
  onClose(handler: (error: Error | null) => void): void {
    this.closeHandler = handler
  }

  /** {@inheritDoc DbusTransport.close} */
  close(): void {
    if (this.closed) return
    this.closed = true
    const own = this.closeHandler
    if (own !== null) own(null)
    const peer = this.peerRef
    if (peer !== null && !peer.closed) {
      peer.closed = true
      const peerHandler = peer.closeHandler
      if (peerHandler !== null) {
        peerHandler(new SelfImpulseError('CANCELLED', 'peer closed the loopback transport'))
      }
    }
  }
}

/** Create a synchronous in-memory duplex pair. */
export function createLoopbackPair(): { left: LoopbackTransport; right: LoopbackTransport } {
  const left = new LoopbackTransport()
  const right = new LoopbackTransport()
  left.pairWith(right)
  right.pairWith(left)
  return { left, right }
}

/** A `node:net` socket wrapped in the transport interface. */
export class SocketTransport implements DbusTransport {
  private dataHandler: ((chunk: Uint8Array) => void) | null = null
  private closeHandler: ((error: Error | null) => void) | null = null
  private closed = false
  private handlerFired = false

  /** Wrap a connected socket. */
  constructor(private readonly socket: Socket) {
    this.socket.on('data', (chunk: Buffer) => {
      const h = this.dataHandler
      if (h !== null) h(chunk)
    })
    this.socket.on('error', (err: Error) => {
      this.finish(err)
    })
    this.socket.on('close', () => {
      this.finish(null)
    })
  }

  /** {@inheritDoc DbusTransport.write} */
  write(data: Uint8Array): void {
    if (this.closed) return
    this.socket.write(Buffer.from(data))
  }

  /** {@inheritDoc DbusTransport.onData} */
  onData(handler: (chunk: Uint8Array) => void): void {
    this.dataHandler = handler
  }

  /** {@inheritDoc DbusTransport.onClose} */
  onClose(handler: (error: Error | null) => void): void {
    this.closeHandler = handler
  }

  /** {@inheritDoc DbusTransport.close} */
  close(): void {
    if (this.closed) return
    this.socket.destroy()
    this.finish(null)
  }

  private finish(error: Error | null): void {
    this.closed = true
    if (this.handlerFired) return
    this.handlerFired = true
    const h = this.closeHandler
    if (h !== null) h(error)
  }
}

/** Connect a unix filesystem socket and wrap it as a transport. */
export async function connectUnixTransport(path: string, timeoutMs = 5000): Promise<SocketTransport> {
  return await new Promise<SocketTransport>((resolve, reject) => {
    const socket = netConnect({ path })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new SelfImpulseError('TOOL_TIMEOUT', `dbus connect to ${path} timed out`))
    }, timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(new SocketTransport(socket))
    })
    socket.once('error', (err: Error) => {
      clearTimeout(timer)
      socket.destroy()
      reject(
        new SelfImpulseError('TOOL_EXECUTION_FAILED', `dbus connect to ${path} failed: ${err.message}`)
      )
    })
  })
}

/** Connect a TCP socket and wrap it as a transport. */
export async function connectTcpTransport(
  host: string,
  port: number,
  timeoutMs = 5000
): Promise<SocketTransport> {
  return await new Promise<SocketTransport>((resolve, reject) => {
    const socket = netConnect({ host, port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new SelfImpulseError('TOOL_TIMEOUT', `dbus connect to ${host}:${port} timed out`))
    }, timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(new SocketTransport(socket))
    })
    socket.once('error', (err: Error) => {
      clearTimeout(timer)
      socket.destroy()
      reject(
        new SelfImpulseError(
          'TOOL_EXECUTION_FAILED',
          `dbus connect to ${host}:${port} failed: ${err.message}`
        )
      )
    })
  })
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

/** One parsed D-Bus address (transport + key/value options). */
export interface ParsedDbusAddress {
  /** Transport family: unix or tcp. */
  transport: 'unix' | 'tcp'
  /** Parsed options (values percent-decoded). */
  options: Record<string, string>
  /** The original address text. */
  raw: string
}

/** Options accepted on a unix address. */
const UNIX_ADDRESS_KEYS: ReadonlySet<string> = new Set(['path', 'abstract', 'tmpdir', 'dir', 'runtime'])

/**
 * Parse a D-Bus address string — the `$DBUS_SESSION_BUS_ADDRESS` /
 * `$AT_SPI_BUS_ADDRESS` form: one or more addresses separated by `;`, each
 * `transport:key=value,key=value` with percent-decoding per the spec.
 */
export function parseDbusAddresses(address: string): ParsedDbusAddress[] {
  const parsed: ParsedDbusAddress[] = []
  for (const candidate of address.split(';')) {
    const raw = candidate.trim()
    if (raw.length === 0) continue
    const colon = raw.indexOf(':')
    if (colon <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', `malformed dbus address '${raw}'`)
    }
    const transport = raw.slice(0, colon)
    if (transport !== 'unix' && transport !== 'tcp') {
      throw new SelfImpulseError('INVALID_INPUT', `unsupported dbus transport '${transport}'`)
    }
    const options: Record<string, string> = {}
    for (const pair of raw.slice(colon + 1).split(',')) {
      if (pair.length === 0) continue
      const eq = pair.indexOf('=')
      if (eq <= 0) {
        throw new SelfImpulseError('INVALID_INPUT', `malformed dbus address option '${pair}'`)
      }
      options[pair.slice(0, eq)] = decodeDbusAddressValue(pair.slice(eq + 1))
    }
    if (transport === 'unix') {
      for (const key of Object.keys(options)) {
        if (!UNIX_ADDRESS_KEYS.has(key)) {
          throw new SelfImpulseError('INVALID_INPUT', `unknown unix address option '${key}'`)
        }
      }
      const hasSocket =
        options.path !== undefined ||
        options.abstract !== undefined ||
        options.dir !== undefined ||
        options.tmpdir !== undefined ||
        options.runtime !== undefined
      if (!hasSocket) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `unix dbus address needs a socket option: '${raw}'`
        )
      }
    } else if (options.host === undefined || options.port === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', `tcp dbus address needs host and port: '${raw}'`)
    }
    parsed.push({ transport, options, raw })
  }
  if (parsed.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'dbus address string contained no addresses')
  }
  return parsed
}

/** Percent-decode an address option value per the D-Bus specification. */
function decodeDbusAddressValue(value: string): string {
  const bytes: number[] = []
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c === '%') {
      const hex = value.slice(i + 1, i + 3)
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `malformed percent escape '%${hex}' in a dbus address`
        )
      }
      bytes.push(parseInt(hex, 16))
      i += 2
    } else {
      bytes.push(value.charCodeAt(i))
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

/** A peer error return, mapped from a D-Bus `error` message. */
export class DbusRemoteError extends Error {
  /** The D-Bus error name, e.g. `org.freedesktop.DBus.Error.UnknownMethod`. */
  readonly errorName: string

  /** Construct from an error message. */
  constructor(
    errorName: string,
    message: string,
    readonly sender: string | null
  ) {
    super(`${errorName}: ${message}`)
    this.name = 'DbusRemoteError'
    this.errorName = errorName
  }
}

/** A handler the connection hosts for incoming method calls. */
export type DbusMethodHandler = (
  message: DbusMessage
) =>
  | Promise<{ body: DbusValue[]; signature: string }>
  | Promise<{ errorName: string; message: string }>

/** Options when opening a connection. */
export interface DbusOpenOptions {
  /** Perform `org.freedesktop.DBus.Hello` and store the unique name (default true). */
  hello?: boolean
  /** Offer to negotiate unix-fd passing (default off; see the file header). */
  negotiateUnixFds?: boolean
  /** Default reply timeout for calls, milliseconds (default 15000). */
  callTimeoutMs?: number
  /** Uid used for the EXTERNAL mechanism (default: the process uid). */
  uid?: number
}

/** The result of a hosted method handler. */
export type DbusHandlerResult =
  | { body: DbusValue[]; signature: string }
  | { errorName: string; message: string }

interface PendingCall {
  resolve: (values: DbusValue[]) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * A live D-Bus connection over any transport: performs the SASL EXTERNAL
 * handshake, optional `Hello`, serial allocation, method-call matching by
 * reply serial and signal dispatch.
 */
export class DbusConnection {
  private readonly pump: TransportPump
  private readonly reader = new DbusMessageReader()
  private readonly endian: DbusEndian = 'l'
  private readonly callTimeoutMs: number
  private serialCounter = 1
  private readonly pending = new Map<number, PendingCall>()
  private readonly signalHandlers = new Map<string, Array<(message: DbusMessage) => void>>()
  private readonly methodHandlers = new Map<string, DbusMethodHandler>()
  private closed = false
  private closeError: Error | null = null
  private uniqueName: string | null = null

  private constructor(
    private readonly transport: DbusTransport,
    callTimeoutMs: number
  ) {
    this.callTimeoutMs = callTimeoutMs
    this.pump = new TransportPump()
    transport.onData((chunk) => this.pump.feed(chunk))
    transport.onClose((error) => {
      this.pump.finish(error)
      this.handleClose(error)
    })
  }

  /** The unique bus name assigned by the daemon after `Hello`, if any. */
  get busName(): string | null {
    return this.uniqueName
  }

  /** Whether the connection has been closed. */
  get isClosed(): boolean {
    return this.closed
  }

  /** The close error, for diagnostics. */
  get error(): Error | null {
    return this.closeError
  }

  /**
   * Open a connection over an already-created transport: run the SASL
   * handshake, optionally say `Hello`, and start the dispatch pump.
   */
  static async open(transport: DbusTransport, options: DbusOpenOptions = {}): Promise<DbusConnection> {
    const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0)
    const sasl = new SaslExternalClient({
      uid,
      negotiateUnixFds: options.negotiateUnixFds === true
    })
    const conn = new DbusConnection(transport, options.callTimeoutMs ?? 15000)
    await conn.handshake(sasl)
    // The pump must run before Hello, or the reply would never dispatch.
    void conn.pumpLoop()
    if (options.hello !== false) {
      const reply = await conn.call(
        'org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus',
        'Hello',
        { signature: '', values: [] }
      )
      if (typeof reply[0] !== 'string') {
        throw new SelfImpulseError('HANDSHAKE_FAILED', 'dbus daemon Hello reply did not carry a name')
      }
      conn.uniqueName = reply[0]
    }
    return conn
  }

  /** Connect to a unix socket path and open the connection. */
  static async connectUnix(path: string, options: DbusOpenOptions = {}): Promise<DbusConnection> {
    const transport = await connectUnixTransport(path)
    try {
      return await DbusConnection.open(transport, options)
    } catch (e) {
      transport.close()
      throw e
    }
  }

  /** Connect to the first usable address in an address string. */
  static async connectAddress(address: string, options: DbusOpenOptions = {}): Promise<DbusConnection> {
    const parsed = parseDbusAddresses(address)
    let lastError: SelfImpulseError | null = null
    for (const candidate of parsed) {
      if (candidate.transport === 'unix') {
        if (candidate.options.path !== undefined) {
          try {
            return await DbusConnection.connectUnix(candidate.options.path, options)
          } catch (e) {
            lastError = e instanceof SelfImpulseError ? e : new SelfImpulseError('INTERNAL', String(e))
          }
        } else if (candidate.options.abstract !== undefined) {
          lastError = new SelfImpulseError(
            'TOOL_EXECUTION_FAILED',
            'abstract unix sockets are not supported by the Node net module'
          )
        }
      } else {
        const port = parseInt(candidate.options.port, 10)
        if (Number.isInteger(port) && port > 0 && port < 65536) {
          try {
            const transport = await connectTcpTransport(candidate.options.host, port)
            return await DbusConnection.open(transport, options)
          } catch (e) {
            lastError = e instanceof SelfImpulseError ? e : new SelfImpulseError('INTERNAL', String(e))
          }
        }
      }
    }
    throw (
      lastError ?? new SelfImpulseError('TOOL_EXECUTION_FAILED', 'dbus address had no connectable transport')
    )
  }

  /**
   * Invoke a method and await its reply body. Rejects with
   * {@link DbusRemoteError} on an error return, `TOOL_TIMEOUT` when the peer
   * never answers, `CANCELLED` when the connection dies first.
   */
  async call(
    destination: string,
    path: string,
    iface: string,
    member: string,
    body: { signature: string; values: DbusValue[] },
    options: { timeoutMs?: number } = {}
  ): Promise<DbusValue[]> {
    if (this.closed) {
      throw new SelfImpulseError('CANCELLED', 'dbus connection is closed')
    }
    const serial = this.allocateSerial()
    const message: DbusMessage = {
      type: 'method_call',
      flags: 0,
      serial,
      destination,
      path,
      interface: iface,
      member,
      bodySignature: body.signature,
      body: body.values
    }
    const timeoutMs = options.timeoutMs ?? this.callTimeoutMs
    return await new Promise<DbusValue[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(serial)
        reject(new SelfImpulseError('TOOL_TIMEOUT', `dbus call ${iface}.${member} timed out`))
      }, timeoutMs)
      this.pending.set(serial, { resolve, reject, timer })
      this.send(message)
    })
  }

  /** Fire-and-forget a signal or a no-reply method call. */
  emit(message: Omit<DbusMessage, 'serial'>): void {
    if (this.closed) return
    this.send({ ...message, serial: this.allocateSerial() })
  }

  /** Register a signal handler; returns the unregistration function. */
  addSignalHandler(
    iface: string,
    member: string,
    handler: (message: DbusMessage) => void
  ): () => void {
    const key = `${iface}.${member}`
    const list = this.signalHandlers.get(key) ?? []
    list.push(handler)
    this.signalHandlers.set(key, list)
    return () => {
      const current = this.signalHandlers.get(key)
      if (current === undefined) return
      const idx = current.indexOf(handler)
      if (idx >= 0) current.splice(idx, 1)
      if (current.length === 0) this.signalHandlers.delete(key)
    }
  }

  /**
   * Host a method handler for (path, interface, member). Incoming calls
   * that match are answered with the handler's result; everything else is
   * answered with `org.freedesktop.DBus.Error.UnknownMethod`.
   */
  addMethodHandler(
    path: string,
    iface: string,
    member: string,
    handler: DbusMethodHandler
  ): () => void {
    const key = `${path}|${iface}|${member}`
    this.methodHandlers.set(key, handler)
    return () => {
      if (this.methodHandlers.get(key) === handler) this.methodHandlers.delete(key)
    }
  }

  /** Close the connection; pending calls reject with `CANCELLED`. */
  close(): void {
    this.handleClose(null)
    this.transport.close()
  }

  // -- internals ----------------------------------------------------------

  private allocateSerial(): number {
    const serial = this.serialCounter
    this.serialCounter = serial + 1
    return serial
  }

  private send(message: DbusMessage): void {
    if (this.closed) return
    const bytes = marshalMessage(message, this.endian)
    this.transport.write(bytes)
  }

  private async handshake(sasl: SaslExternalClient): Promise<void> {
    this.transport.write(Buffer.from([DBUS_SASL_INITIAL_BYTE]))
    this.transport.write(Buffer.from(`${sasl.startLine()}\r\n`, 'ascii'))
    while (!sasl.done) {
      const line = await this.pump.readLine()
      const step = sasl.handleServerLine(line)
      switch (step.kind) {
        case 'send':
          for (const out of step.lines) {
            this.transport.write(Buffer.from(`${out}\r\n`, 'ascii'))
          }
          break
        case 'send-and-complete':
          for (const out of step.lines) {
            this.transport.write(Buffer.from(`${out}\r\n`, 'ascii'))
          }
          return
        case 'complete':
          return
        case 'failed':
          throw new SelfImpulseError('HANDSHAKE_FAILED', `dbus SASL handshake failed: ${step.reason}`)
      }
    }
  }

  private async pumpLoop(): Promise<void> {
    try {
      while (!this.closed) {
        const chunk = await this.pump.readSome()
        if (chunk === null) return
        for (const message of this.reader.push(chunk)) {
          this.dispatch(message)
        }
      }
    } catch (e) {
      this.handleClose(e instanceof Error ? e : new SelfImpulseError('INTERNAL', String(e)))
    }
  }

  private dispatch(message: DbusMessage): void {
    switch (message.type) {
      case 'method_return': {
        if (message.replySerial === undefined) return
        const pending = this.pending.get(message.replySerial)
        if (pending !== undefined) {
          clearTimeout(pending.timer)
          this.pending.delete(message.replySerial)
          pending.resolve(message.body)
        }
        return
      }
      case 'error': {
        if (message.replySerial === undefined) return
        const pending = this.pending.get(message.replySerial)
        const remote = new DbusRemoteError(
          message.errorName ?? 'org.freedesktop.DBus.Error.Failed',
          typeof message.body[0] === 'string' ? message.body[0] : '',
          message.sender ?? null
        )
        if (pending !== undefined) {
          clearTimeout(pending.timer)
          this.pending.delete(message.replySerial)
          pending.reject(remote)
        }
        return
      }
      case 'signal': {
        if (message.interface === undefined || message.member === undefined) return
        const list = this.signalHandlers.get(`${message.interface}.${message.member}`)
        if (list === undefined) return
        for (const fn of list) fn(message)
        return
      }
      case 'method_call': {
        void this.answerMethodCall(message)
        return
      }
    }
  }

  private async answerMethodCall(message: DbusMessage): Promise<void> {
    if (message.path === undefined || message.interface === undefined || message.member === undefined) {
      return
    }
    const key = `${message.path}|${message.interface}|${message.member}`
    const handler = this.methodHandlers.get(key)
    if (handler === undefined) {
      this.sendUnknownMethod(message)
      return
    }
    let result: DbusHandlerResult
    try {
      result = await handler(message)
    } catch (e) {
      this.send({
        type: 'error',
        flags: 0,
        serial: this.allocateSerial(),
        replySerial: message.serial,
        errorName: 'org.freedesktop.DBus.Error.Failed',
        destination: message.sender,
        bodySignature: 's',
        body: [e instanceof Error ? e.message : String(e)]
      })
      return
    }
    if ('errorName' in result) {
      this.send({
        type: 'error',
        flags: 0,
        serial: this.allocateSerial(),
        replySerial: message.serial,
        errorName: result.errorName,
        destination: message.sender,
        bodySignature: 's',
        body: [result.message]
      })
    } else {
      this.send({
        type: 'method_return',
        flags: 0,
        serial: this.allocateSerial(),
        replySerial: message.serial,
        destination: message.sender,
        bodySignature: result.signature,
        body: result.body
      })
    }
  }

  private sendUnknownMethod(message: DbusMessage): void {
    this.send({
      type: 'error',
      flags: 0,
      serial: this.allocateSerial(),
      replySerial: message.serial,
      errorName: 'org.freedesktop.DBus.Error.UnknownMethod',
      destination: message.sender,
      bodySignature: 's',
      body: [
        `No such method '${String(message.member ?? '')}' on object '${String(message.path ?? '')}'`
      ]
    })
  }

  private handleClose(error: Error | null): void {
    if (this.closed) return
    this.closed = true
    this.closeError = error
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new SelfImpulseError('CANCELLED', 'dbus connection closed'))
    }
    this.pending.clear()
  }
}

// ---------------------------------------------------------------------------
// Transport pump: buffered line + raw reads without losing bytes
// ---------------------------------------------------------------------------

/**
 * Buffers everything a transport produces and hands it out either as
 * CRLF-terminated lines (SASL phase) or raw chunks (binary phase), so the
 * transition from auth to messages never loses a byte.
 */
class TransportPump {
  private buffer: Buffer = Buffer.alloc(0)
  private closed = false
  private closeError: Error | null = null
  private readonly lineWaiters: Array<{
    resolve: (line: string) => void
    reject: (error: Error) => void
  }> = []
  private readonly dataWaiters: Array<{
    resolve: (chunk: Buffer | null) => void
    reject: (error: Error) => void
  }> = []

  /** Receive a data chunk from the transport. */
  feed(chunk: Uint8Array): void {
    this.buffer =
      this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, Buffer.from(chunk)])
    this.drain()
  }

  /** The transport is gone; waiters reject or resolve empty. */
  finish(error: Error | null): void {
    this.closed = true
    this.closeError = error
    this.drain()
  }

  /** Await the next complete line (terminator stripped, trailing CR dropped). */
  readLine(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.lineWaiters.push({ resolve, reject })
      this.drain()
    })
  }

  /** Await the next available raw bytes, or `null` once closed and drained. */
  readSome(): Promise<Buffer | null> {
    return new Promise<Buffer | null>((resolve, reject) => {
      this.dataWaiters.push({ resolve, reject })
      this.drain()
    })
  }

  private drain(): void {
    // 1. satisfy line waiters while a terminator exists
    while (this.lineWaiters.length > 0) {
      let lf = -1
      for (let i = 0; i < this.buffer.length; i++) {
        if (this.buffer.readUInt8(i) === 0x0a) {
          lf = i
          break
        }
      }
      if (lf < 0) break
      let line = this.buffer.toString('ascii', 0, lf)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      this.buffer = this.buffer.subarray(lf + 1)
      const waiter = this.lineWaiters.shift()
      if (waiter !== undefined) waiter.resolve(line)
    }
    // 2. a closed transport can never produce another line
    if (this.closed) {
      while (this.lineWaiters.length > 0) {
        const waiter = this.lineWaiters.shift()
        if (waiter !== undefined) {
          waiter.reject(
            this.closeError ??
              new SelfImpulseError('HANDSHAKE_FAILED', 'transport closed during the SASL handshake')
          )
        }
      }
    }
    // 3. satisfy raw waiters
    while (this.dataWaiters.length > 0) {
      if (this.buffer.length > 0) {
        const chunk = this.buffer
        this.buffer = Buffer.alloc(0)
        const waiter = this.dataWaiters.shift()
        if (waiter !== undefined) waiter.resolve(chunk)
        continue
      }
      if (this.closed) {
        const waiter = this.dataWaiters.shift()
        if (waiter !== undefined) waiter.resolve(null)
        continue
      }
      break
    }
  }
}
