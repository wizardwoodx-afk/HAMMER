import { describe, expect, it } from 'vitest'
import {
  addressKind,
  addressMatchesCidr,
  addressRange,
  isValidAddress,
  parseAddress,
  parseCidr
} from './netaddr'

describe('isValidAddress', () => {
  it('accepts IPv4 and IPv6 literals', () => {
    expect(isValidAddress('10.1.2.3')).toBe(true)
    expect(isValidAddress('::1')).toBe(true)
    expect(isValidAddress('2001:db8::1')).toBe(true)
    expect(isValidAddress('::ffff:192.168.1.1')).toBe(true)
  })

  it('rejects non-literals', () => {
    expect(isValidAddress('')).toBe(false)
    expect(isValidAddress('example.com')).toBe(false)
    expect(isValidAddress('10.1.2.3:443')).toBe(false)
    expect(isValidAddress('fe80::1%eth0')).toBe(false)
    expect(isValidAddress('999.1.1.1')).toBe(false)
  })
})

describe('parseAddress', () => {
  it('stores IPv4 in mapped form inside sixteen bytes', () => {
    const addr = parseAddress('127.0.0.1')
    expect(addressKind(addr)).toBe('ipv4')
    expect([...addr.bytes.subarray(10)]).toEqual([0xff, 0xff, 127, 0, 0, 1])
  })

  it('expands IPv6 with :: and an embedded IPv4 tail', () => {
    const addr = parseAddress('::ffff:10.0.0.1')
    expect([...addr.bytes.subarray(10)]).toEqual([0xff, 0xff, 10, 0, 0, 1])
    const loop = parseAddress('::1')
    expect([...loop.bytes]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
  })

  it('throws for non-literals', () => {
    expect(() => parseAddress('nope')).toThrow()
  })
})

describe('parseCidr', () => {
  it('accepts a clean network block', () => {
    expect(parseCidr('10.0.0.0/8').prefix).toBe(8)
    expect(parseCidr('2001:db8::/32').prefix).toBe(32)
  })

  it('rejects host bits set in the network part', () => {
    expect(() => parseCidr('10.1.0.0/8')).toThrow()
    expect(() => parseCidr('2001:db8::1/32')).toThrow()
  })

  it('rejects malformed input', () => {
    expect(() => parseCidr('10.0.0.0')).toThrow()
    expect(() => parseCidr('10.0.0.0/33')).toThrow()
    expect(() => parseCidr('10.0.0.0/x')).toThrow()
  })
})

describe('addressMatchesCidr', () => {
  it('matches IPv4 at the prefix width', () => {
    const cidr = parseCidr('192.168.0.0/16')
    expect(addressMatchesCidr(parseAddress('192.168.4.9'), cidr)).toBe(true)
    expect(addressMatchesCidr(parseAddress('192.169.4.9'), cidr)).toBe(false)
    expect(addressMatchesCidr(parseAddress('10.0.0.1'), cidr)).toBe(false)
  })

  it('matches IPv6 at the prefix width', () => {
    const cidr = parseCidr('2001:db8::/32')
    expect(addressMatchesCidr(parseAddress('2001:db8:1::9'), cidr)).toBe(true)
    expect(addressMatchesCidr(parseAddress('2001:db9::9'), cidr)).toBe(false)
  })

  it('matches an IPv4-mapped IPv6 address against an IPv4 block', () => {
    const cidr = parseCidr('10.0.0.0/8')
    expect(addressMatchesCidr(parseAddress('::ffff:10.1.2.3'), cidr)).toBe(true)
    expect(addressMatchesCidr(parseAddress('::ffff:11.1.2.3'), cidr)).toBe(false)
  })

  it('does not match across families without the mapped prefix', () => {
    const cidr = parseCidr('2001:db8::/32')
    expect(addressMatchesCidr(parseAddress('10.0.0.1'), cidr)).toBe(false)
  })
})

describe('addressRange', () => {
  it('classifies IPv4 ranges', () => {
    expect(addressRange(parseAddress('8.8.8.8'))).toBe('unicast')
    expect(addressRange(parseAddress('127.0.0.1'))).toBe('loopback')
    expect(addressRange(parseAddress('10.0.0.1'))).toBe('private')
    expect(addressRange(parseAddress('172.20.0.1'))).toBe('private')
    expect(addressRange(parseAddress('192.168.1.1'))).toBe('private')
    expect(addressRange(parseAddress('169.254.1.1'))).toBe('linkLocal')
    expect(addressRange(parseAddress('100.64.0.1'))).toBe('carrierGradeNat')
    expect(addressRange(parseAddress('0.0.0.0'))).toBe('unspecified')
    expect(addressRange(parseAddress('224.0.0.1'))).toBe('multicast')
  })

  it('classifies IPv6 ranges', () => {
    expect(addressRange(parseAddress('2606:4700::1111'))).toBe('unicast')
    expect(addressRange(parseAddress('::1'))).toBe('loopback')
    expect(addressRange(parseAddress('::'))).toBe('unspecified')
    expect(addressRange(parseAddress('fd00::1'))).toBe('uniqueLocal')
    expect(addressRange(parseAddress('fe80::1'))).toBe('linkLocal')
    expect(addressRange(parseAddress('ff02::1'))).toBe('multicast')
    expect(addressRange(parseAddress('2001:db8::1'))).toBe('reserved')
  })

  it('classifies mapped IPv6 by the embedded IPv4', () => {
    expect(addressRange(parseAddress('::ffff:10.0.0.1'))).toBe('private')
    expect(addressRange(parseAddress('::ffff:8.8.8.8'))).toBe('unicast')
  })
})
