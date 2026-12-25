/**
 * SelfImpulse — ciphercore network-address primitives.
 *
 * The egress policy engine needs three address questions answered exactly:
 * is this string an IP literal, does an address fall inside a CIDR block,
 * and is an address outside the public unicast space. The reference build
 * answered them through the `ipaddr.js` npm package; this build carries no
 * such dependency, so the same semantics are implemented here on the Node
 * builtins (`node:net` for literal validation, `node:buffer` for the
 * six-to-four conversion).
 *
 * Semantics preserved from the package the engine was written against:
 *
 * - `isValid` accepts IPv4 dotted quads and IPv6 (including an embedded
 *   IPv4 tail); anything with a zone id or port suffix is not a literal.
 * - `parseCIDR` accepts `network/prefix` for both families and rejects a
 *   non-zero host part (a CIDR names a network, not a range with slop).
 * - `match` compares at the prefix width; an IPv4-mapped IPv6 address
 *   matches an IPv4 block by its embedded address.
 * - `range` classifies like ipaddr.js: `unicast` is everything routable
 *   and public; loopback, private RFC1918, link-local, carrier-grade NAT,
 *   unspecified and multicast/reserved each get their own name.
 *
 * Public surface: `parseAddress`, `parseCidr`, `isValidAddress`,
 * `addressKind`, `addressRange`, `addressMatchesCidr`.
 */

import { isIP } from 'node:net'
import { SelfImpulseError } from '@shared/sovereign'

/** An IPv4 or IPv6 address in its 16-byte canonical form. */
export interface ParsedAddress {
  kind: 'ipv4' | 'ipv6'
  /** Canonical textual form (IPv4 dotted quad, IPv6 compressed). */
  text: string
  /** Sixteen bytes; IPv4 lives in the last four. */
  bytes: Uint8Array
}

/** One CIDR block: network address plus prefix width. */
export interface ParsedCidr {
  network: ParsedAddress
  prefix: number
}

/** `isValid` from the package: an IPv4 or IPv6 literal, nothing else. */
export function isValidAddress(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false
  // Some Node versions accept a zone id ("fe80::1%eth0") from isIP; an
  // interface-scoped address is never a meaningful egress destination,
  // so zone ids are refused here regardless.
  if (value.includes('%')) return false
  return isIP(value) !== 0
}

/**
 * Parse an address literal into 16 canonical bytes. IPv4 is stored as an
 * IPv4-mapped IPv6 (`::ffff:a.b.c.d`) so both families compare with one
 * routine. Throws `INVALID_INPUT` for non-literals.
 */
export function parseAddress(value: string): ParsedAddress {
  const family = typeof value === 'string' ? isIP(value) : 0
  if (family === 4) {
    const bytes = new Uint8Array(16)
    bytes[10] = 0xff
    bytes[11] = 0xff
    const octets = value.split('.').map(Number)
    for (let i = 0; i < 4; i++) bytes[12 + i] = octets[i]!
    return { kind: 'ipv4', text: value, bytes }
  }
  if (family === 6) {
    return { kind: 'ipv6', text: value, bytes: ipv6ToBytes(value) }
  }
  throw new SelfImpulseError('INVALID_INPUT', `ciphercore: "${String(value)}" is not an IP address`)
}

/** Parse `network/prefix`; the host bits must already be zero. */
export function parseCidr(value: string): ParsedCidr {
  if (typeof value !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'ciphercore: CIDR must be a string')
  }
  const slash = value.indexOf('/')
  if (slash <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', `ciphercore: "${value}" is not a CIDR block`)
  }
  const network = parseAddress(value.slice(0, slash))
  const prefixText = value.slice(slash + 1)
  if (!/^\d{1,3}$/.test(prefixText)) {
    throw new SelfImpulseError('INVALID_INPUT', `ciphercore: "${value}" has a malformed prefix`)
  }
  const prefix = Number(prefixText)
  const width = network.kind === 'ipv4' ? 32 : 128
  if (prefix > width) {
    throw new SelfImpulseError('INVALID_INPUT', `ciphercore: "${value}" prefix exceeds the address width`)
  }
  // IPv4 lives in the last four bytes of the canonical form; the mapped
  // prefix is not part of the address the prefix width describes.
  const hostBytes = network.kind === 'ipv4' ? network.bytes.subarray(12) : network.bytes
  if (!hostBitsClear(hostBytes, prefix)) {
    throw new SelfImpulseError('INVALID_INPUT', `ciphercore: "${value}" has host bits set in the network part`)
  }
  return { network, prefix }
}

/** `addr.match(cidr)` for the egress host check. */
export function addressMatchesCidr(address: ParsedAddress, cidr: ParsedCidr): boolean {
  if (address.kind !== cidr.network.kind) {
    // An IPv4-mapped IPv6 address (::ffff:a.b.c.d) matches an IPv4 block by
    // its embedded address, exactly like the package's convert step.
    if (address.kind === 'ipv6' && cidr.network.kind === 'ipv4') {
      if (!isV4Mapped(address.bytes)) return false
      return bytesMatchPrefix(address.bytes.subarray(12), cidr.network.bytes.subarray(12), cidr.prefix)
    }
    return false
  }
  if (address.kind === 'ipv4') {
    return bytesMatchPrefix(address.bytes.subarray(12), cidr.network.bytes.subarray(12), cidr.prefix)
  }
  return bytesMatchPrefix(address.bytes, cidr.network.bytes, cidr.prefix)
}

/** `addr.kind()` from the package (`'ipv4' | 'ipv6'`). */
export function addressKind(value: ParsedAddress): 'ipv4' | 'ipv6' {
  return value.kind
}

/**
 * `addr.range()` from the package. Only `unicast` means public; every
 * other name is a reason to refuse an egress destination.
 */
export function addressRange(address: ParsedAddress): string {
  if (address.kind === 'ipv4') {
    const [a, b, c, d] = ipv4Octets(address.bytes) as [number, number, number, number]
    if (a === 0) return 'unspecified'
    if (a === 127) return 'loopback'
    if (a === 10) return 'private'
    if (a === 172 && b >= 16 && b <= 31) return 'private'
    if (a === 192 && b === 168) return 'private'
    if (a === 169 && b === 254) return 'linkLocal'
    if (a === 100 && b >= 64 && b <= 127) return 'carrierGradeNat'
    if (a === 192 && b === 0) return 'reserved'
    if (a === 198 && (b === 18 || b === 19)) return 'reserved'
    if (a === 198 && b === 51 && c === 100) return 'reserved'
    if (a === 203 && b === 0 && c === 113) return 'reserved'
    if (a === 255 && b === 255 && c === 255 && d === 255) return 'broadcast'
    if (a >= 240) return 'reserved'
    if (a >= 224) return 'multicast'
    return 'unicast'
  }
  const g = ipv6Groups(address.bytes)
  const allZero = g.every((x) => x === 0)
  if (allZero) return 'unspecified'
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return 'loopback'
  if (isV4Mapped(address.bytes)) {
    return addressRange({ kind: 'ipv4', text: '', bytes: address.bytes })
  }
  if ((g[0]! & 0xfe00) === 0xfc00) return 'uniqueLocal'
  if ((g[0]! & 0xffc0) === 0xfe80) return 'linkLocal'
  if ((g[0]! & 0xff00) === 0xff00) return 'multicast'
  if (g[0] === 0x2001 && g[1] === 0x0db8) return 'reserved'
  return 'unicast'
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

function bytesMatchPrefix(a: Uint8Array, b: Uint8Array, prefix: number): boolean {
  const fullBytes = prefix >> 3
  for (let i = 0; i < fullBytes; i++) {
    if (a[i] !== b[i]) return false
  }
  const restBits = prefix & 7
  if (restBits === 0) return true
  const mask = (0xff << (8 - restBits)) & 0xff
  return ((a[fullBytes]! ^ b[fullBytes]!) & mask) === 0
}

/** True when every bit after `prefix` is zero. */
function hostBitsClear(bytes: Uint8Array, prefix: number): boolean {
  const fullBytes = prefix >> 3
  const restBits = prefix & 7
  if (restBits !== 0) {
    const mask = (0xff >> restBits) & 0xff
    if ((bytes[fullBytes]! & mask) !== 0) return false
    for (let i = fullBytes + 1; i < bytes.length; i++) if (bytes[i] !== 0) return false
    return true
  }
  for (let i = fullBytes; i < bytes.length; i++) if (bytes[i] !== 0) return false
  return true
}

function ipv4Octets(bytes: Uint8Array): number[] {
  return [bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!]
}

function isV4Mapped(bytes: Uint8Array): boolean {
  for (let i = 0; i < 10; i++) if (bytes[i] !== 0) return false
  return bytes[10] === 0xff && bytes[11] === 0xff
}

function ipv6Groups(bytes: Uint8Array): number[] {
  const groups: number[] = []
  for (let i = 0; i < 8; i++) groups.push((bytes[i * 2]! << 8) | bytes[i * 2 + 1]!)
  return groups
}

function ipv6ToBytes(text: string): Uint8Array {
  // isIP already accepted the text; expand `::` and any embedded IPv4 tail.
  let value = text
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':')
    const v4 = value.slice(lastColon + 1).split('.').map(Number)
    const high = ((v4[0]! << 8) | v4[1]!).toString(16)
    const low = ((v4[2]! << 8) | v4[3]!).toString(16)
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`
  }
  const halves = value.split('::')
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = 8 - head.length - tail.length
  const tokens = [...head, ...new Array<string>(Math.max(fill, 0)).fill('0'), ...tail]
  const out = new Uint8Array(16)
  for (let i = 0; i < 8 && i < tokens.length; i++) {
    const group = parseInt(tokens[i]!, 16)
    out[i * 2] = (group >> 8) & 0xff
    out[i * 2 + 1] = group & 0xff
  }
  return out
}
