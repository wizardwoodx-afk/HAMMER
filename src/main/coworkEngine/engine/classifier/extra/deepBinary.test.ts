// Behavioral tests for the ported deep-binary classifier pack. Every fixture is
// a hand-built minimal buffer; every expectation tests real parser output.

import { describe, expect, it } from 'vitest'

import { ByteReader, inspectMedia } from './media-metadata'
import {
  anomalyFlags,
  byteHistogram,
  detectStrings,
  findPattern,
  hexdump,
  parseHexAscii,
  shannonEntropy,
} from './binary-utils'
import {
  DEEP_SIGNATURE_COUNT,
  DEEP_SIGNATURES,
  deepSignatureById,
  detectDwgVersion,
  hasParquetFooter,
  isBinaryStl,
  looksLikeBson,
  matchDeepSignatures,
} from './signatures-deep'
import { decodeFixed16x16, inspectTtf, inspectWoff, macEpochToDate } from './font-deep'
import { inspectElf, inspectMachO, inspectPe } from './executable-deep'
import { inspectOoxml, readZipEntries } from './office-deep'
import { inspectGzip, inspectTar, inspectZip } from './archive-internals'
import { runTextProbes, sniffCsvDialect } from './text-probes'
import { archiveRiskTier, inspectDeepBinary } from './deep-binary'

// ---------------------------------------------------------------------------
// Byte-building helpers (all little/big endian explicit — no library deps)
// ---------------------------------------------------------------------------

function concat(...parts: ArrayLike<number>[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) out[at++] = part[i]
  }
  return out
}

function ascii(text: string): number[] {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i) & 0xff)
  return out
}

function utf16be(text: string): number[] {
  const out: number[] = []
  for (const ch of text) out.push((ch.charCodeAt(0) >> 8) & 0xff, ch.charCodeAt(0) & 0xff)
  return out
}

function u16be(n: number): number[] {
  return [(n >>> 8) & 0xff, n & 0xff]
}
function u32be(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
}
function u16le(n: number): number[] {
  return [n & 0xff, (n >>> 8) & 0xff]
}
function u32le(n: number): number[] {
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
}
function u64le(n: number): number[] {
  return [...u32le(n >>> 0), ...u32le(Math.floor(n / 0x100000000))]
}

interface ZipPart {
  readonly name: string
  readonly text: string
}

/** Minimal STORED ZIP: local headers + central directory + EOCD. */
function buildZip(parts: readonly ZipPart[]): Uint8Array {
  const locals: number[][] = []
  const centrals: number[][] = []
  let offset = 0
  for (const part of parts) {
    const name = ascii(part.name)
    const data = ascii(part.text)
    const local = concat(
      u32le(0x04034b50), u16le(20), u16le(0), u16le(0), u16le(0), u16le(0),
      u32le(0), u32le(data.length), u32le(data.length),
      u16le(name.length), u16le(0), name, data,
    )
    const central = concat(
      u32le(0x02014b50), u16le(20), u16le(20), u16le(0), u16le(0), u16le(0), u16le(0),
      u32le(0), u32le(data.length), u32le(data.length),
      u16le(name.length), u16le(0), u16le(0), u16le(0), u16le(0), u32le(0), u32le(offset),
      name,
    )
    locals.push(Array.from(local))
    centrals.push(Array.from(central))
    offset += local.length
  }
  const centralDirectory = concat(...centrals)
  const eocd = concat(
    u32le(0x06054b50), u16le(0), u16le(0),
    u16le(parts.length), u16le(parts.length),
    u32le(centralDirectory.length), u32le(offset), u16le(0),
  )
  return concat(...locals, centralDirectory, eocd)
}

/** Minimal sfnt container with name / OS-2 / head / post / hhea / maxp. */
function buildTtf(): Uint8Array {
  const names = ['TestFont', 'Regular', 'Version 1.000']
  const nameIds = [1, 2, 5]
  const encoded = names.map(utf16be)
  let stringCursor = 0
  const records: number[] = []
  for (let i = 0; i < names.length; i++) {
    records.push(
      ...u16be(3), ...u16be(1), ...u16be(0x0409), ...u16be(nameIds[i]),
      ...u16be(encoded[i].length), ...u16be(stringCursor),
    )
    stringCursor += encoded[i].length
  }
  const nameTable = concat(
    u16be(0), u16be(names.length), u16be(6 + names.length * 12),
    records, ...encoded,
  )

  const os2 = new Array<number>(78).fill(0)
  os2.splice(0, 2, ...u16be(0))
  os2.splice(4, 2, ...u16be(700))
  os2.splice(6, 2, ...u16be(5))
  os2[32] = 2 // PANOSE family kind: text and display
  os2.splice(58, 4, ...ascii('TEST'))
  os2.splice(62, 2, ...u16be(0x0020)) // fsSelection BOLD
  os2.splice(68, 2, ...u16be(800))
  os2.splice(70, 2, ...u16be(-200 & 0xffff))

  const macSeconds = 1_577_836_800 + 2_082_844_800 // 2020-01-01 UTC + Mac epoch
  const macTimestamp = [...u32be(Math.floor(macSeconds / 0x1_0000_0000)), ...u32be(macSeconds >>> 0)]
  const head = concat(
    u32be(0x00010000), u32be(0x00010000), u32be(0), u32be(0x5f0f3cf5),
    u16be(0), u16be(1000),
    macTimestamp, macTimestamp,
    u16be(0), u16be(0), u16be(1000), u16be(1000),
    u16be(0x0001), u16be(8), u16be(2), u16be(0), u16be(0),
  )

  const post = concat(
    u32be(0x00010000), u32be(0), u16be(0), u16be(0), u32be(0), new Array<number>(16).fill(0),
  )
  const hhea = concat(
    u32be(0x00010000), u16be(800), u16be(-200 & 0xffff), u16be(200),
    new Array<number>(22).fill(0), u16be(0), u16be(1),
  )
  const maxp = concat(u32be(0x00010000), u16be(257))

  const tables: Array<{ tag: string; data: number[] }> = [
    { tag: 'name', data: Array.from(nameTable) },
    { tag: 'OS/2', data: os2 },
    { tag: 'head', data: Array.from(head) },
    { tag: 'post', data: Array.from(post) },
    { tag: 'hhea', data: Array.from(hhea) },
    { tag: 'maxp', data: Array.from(maxp) },
  ]
  let dataOffset = 12 + tables.length * 16
  const directory: number[] = []
  const bodies: number[][] = []
  for (const table of tables) {
    directory.push(...ascii(table.tag), ...u32be(0), ...u32be(dataOffset), ...u32be(table.data.length))
    const pad = (4 - (table.data.length % 4)) % 4
    bodies.push([...table.data, ...new Array<number>(pad).fill(0)])
    dataOffset += table.data.length + pad
  }
  return concat(
    u32be(0x00010000), u16be(tables.length), u16be(0), u16be(0), u16be(0),
    directory, ...bodies,
  )
}

function buildElf(): Uint8Array {
  const bytes = new Array<number>(64).fill(0)
  bytes.splice(0, 4, 0x7f, 0x45, 0x4c, 0x46) // \x7fELF
  bytes[4] = 2 // EI_CLASS = ELF64
  bytes[5] = 1 // EI_DATA = little
  bytes[6] = 1 // EI_VERSION
  bytes[7] = 3 // EI_OSABI = Linux
  bytes.splice(16, 2, ...u16le(2)) // e_type = ET_EXEC
  bytes.splice(18, 2, ...u16le(62)) // e_machine = EM_X86_64
  bytes.splice(24, 8, ...u64le(0x1000)) // e_entry
  bytes.splice(52, 2, ...u16le(64)) // e_ehsize
  return Uint8Array.from(bytes)
}

function buildPe(): Uint8Array {
  const bytes = new Array<number>(512).fill(0)
  bytes[0] = 0x4d
  bytes[1] = 0x5a // MZ
  bytes.splice(0x3c, 4, ...u32le(0x40)) // e_lfanew
  bytes.splice(0x40, 4, ...u32le(0x00004550)) // PE\0\0
  bytes.splice(0x44, 2, ...u16le(0x014c)) // IMAGE_FILE_MACHINE_I386
  bytes.splice(0x46, 2, ...u16le(0)) // 0 sections
  bytes.splice(0x54, 2, ...u16le(0xe0)) // SizeOfOptionalHeader
  bytes.splice(0x56, 2, ...u16le(0x0002)) // IMAGE_FILE_EXECUTABLE_IMAGE
  bytes.splice(0x58, 2, ...u16le(0x10b)) // PE32 optional magic
  bytes.splice(0x58 + 68, 2, ...u16le(3)) // IMAGE_SUBSYSTEM_WINDOWS_CUI
  return Uint8Array.from(bytes)
}

function buildMachO(): Uint8Array {
  const bytes = new Array<number>(64).fill(0)
  bytes.splice(0, 4, 0xfe, 0xed, 0xfa, 0xcf) // MH_MAGIC_64 (big-endian)
  bytes.splice(4, 4, ...u32be(0x01000007)) // CPU_TYPE_X86_64
  bytes.splice(8, 4, ...u32be(0)) // x86_64 base subtype
  bytes.splice(12, 4, ...u32be(2)) // MH_EXECUTE
  return Uint8Array.from(bytes)
}

function buildGzip(): Uint8Array {
  return concat(
    [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3], // header: deflate, no flags, Unix
    [1, 2, 3, 4, 5, 6, 7, 8], // opaque deflate payload (not inflated)
    u32le(0), u32le(1234), // CRC32 + ISIZE trailer
  )
}

function buildTar(): Uint8Array {
  const header = new Array<number>(512).fill(0)
  const put = (offset: number, text: string): void => {
    const chunk = ascii(text)
    header.splice(offset, chunk.length, ...chunk)
  }
  put(0, 'hello.txt')
  put(100, '0000644\0')
  put(108, '0001000\0')
  put(116, '0001000\0')
  put(124, '00000000015\0') // octal 15 = 13 bytes of data
  put(136, '00000000000\0')
  for (let i = 148; i < 156; i++) header[i] = 0x20
  header[156] = 0x30 // typeflag '0' (regular file)
  put(257, 'ustar')
  header[262] = 0
  put(263, '00')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]
  put(148, `${sum.toString(8).padStart(6, '0')}\0 `)
  const data = ascii('Hello, world!') // 13 bytes
  const dataBlock = [...data, ...new Array<number>(512 - data.length).fill(0)]
  return Uint8Array.from([...header, ...dataBlock, ...new Array<number>(512).fill(0)])
}

function buildPng(width: number, height: number): Uint8Array {
  return concat(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    u32be(13), ascii('IHDR'),
    u32be(width), u32be(height), [8, 2, 0, 0, 0], u32be(0),
    u32be(0), ascii('IEND'), u32be(0),
  )
}

function buildGif(): Uint8Array {
  return concat(
    ascii('GIF89a'), u16le(10), u16le(20), [0x00, 0x00, 0x00],
    [0x2c, 0, 0, 0, 0, 10, 0, 20, 0, 0x00, 0x02, 0x00],
    [0x3b],
  )
}

// ---------------------------------------------------------------------------
// ByteReader bounds behaviour
// ---------------------------------------------------------------------------

describe('ByteReader (bounds-checked primitives)', () => {
  it('reads big- and little-endian primitives and tracks position', () => {
    const r = new ByteReader(Uint8Array.from([0x12, 0x34, 0x56, 0x78]))
    expect(r.u16be()).toBe(0x1234)
    expect(r.u16le()).toBe(0x7856) // bytes 2..3, little-endian
    expect(r.position).toBe(4)
    expect(r.remaining()).toBe(0)
    expect(r.ok()).toBe(true)
  })

  it('returns zero and counts an overflow instead of throwing', () => {
    const r = new ByteReader(Uint8Array.from([0x01]))
    expect(r.u8()).toBe(1)
    expect(r.u32be()).toBe(0)
    expect(r.overflowCount()).toBe(1)
    expect(r.ok()).toBe(false)
    r.seek(999)
    expect(r.position).toBe(1)
    expect(r.bytes(4).length).toBe(0)
  })

  it('clamps the constructor offset and supports u64le', () => {
    const bytes = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])
    expect(new ByteReader(bytes, 99).position).toBe(8)
    expect(new ByteReader(bytes).u64le()).toBe(Number(0x0807060504030201n))
  })
})

// ---------------------------------------------------------------------------
// Binary utilities
// ---------------------------------------------------------------------------

describe('binary utilities', () => {
  it('computes Shannon entropy and byte histograms', () => {
    expect(shannonEntropy(Uint8Array.from([7, 7, 7, 7]))).toBe(0)
    expect(shannonEntropy(Uint8Array.from([0, 1, 2, 3]))).toBe(2)
    const counts = byteHistogram(Uint8Array.from([5, 5, 9]))
    expect(counts.length).toBe(256)
    expect(counts[5]).toBe(2)
    expect(counts[9]).toBe(1)
  })

  it('parses strict hex ASCII and rejects malformed input', () => {
    const parsed = parseHexAscii('01ABff')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(Array.from(parsed.value)).toEqual([1, 171, 255])
    expect(parseHexAscii('abc').ok).toBe(false)
    const bad = parseHexAscii('gg')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.code).toBe('INVALID_INPUT')
  })

  it('finds masked byte patterns only at matching offsets', () => {
    const bytes = Uint8Array.from([0xaa, 0x01, 0x02, 0xbb, 0xaa, 0x09, 0x02])
    expect(findPattern(bytes, Uint8Array.from([0xaa, 0x02]), 0, Uint8Array.from([0xff, 0x00]))).toEqual([0, 4])
    expect(findPattern(bytes, Uint8Array.from([0xaa, 0x02]))).toEqual([])
    expect(findPattern(bytes, Uint8Array.from([0xaa]), 0, undefined, 1)).toEqual([0])
  })

  it('extracts and classifies printable strings from both passes', () => {
    const bytes = concat(ascii('\x00https://example.com/a/b\x00'), utf16be('WIDESTRING'), [0, 0])
    const found = detectStrings(bytes, { minLength: 4 })
    expect(found.some((s) => s.value === 'https://example.com/a/b' && s.encoding === 'ascii' && s.tags.includes('url'))).toBe(true)
    expect(found.some((s) => s.value === 'WIDESTRING' && s.encoding === 'utf-16le')).toBe(true)
  })

  it('renders canonical hexdumps and structural anomaly flags', () => {
    expect(hexdump(Uint8Array.from([0x4d, 0x5a, 0x00, 0xff]), 0, 4)).toContain('00000000  4d 5a 00 ff')
    expect(hexdump(Uint8Array.from([0x4d, 0x5a]), 0, 2)).toContain('|MZ|')
    const padded = Uint8Array.from([...new Array<number>(768).fill(0x41), ...new Array<number>(256).fill(0)])
    const flags = anomalyFlags(padded)
    expect(flags.some((f) => f.flag === 'zero-tail')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Deep signatures
// ---------------------------------------------------------------------------

describe('deep signature registry', () => {
  it('matches fixed-offset magics and masked frames', () => {
    const numpy = matchDeepSignatures(concat([0x93], ascii('NUMPY'), [0x01, 0x00]))
    expect(numpy[0]?.signatureId).toBe('numpy-array')
    const skippable = matchDeepSignatures(Uint8Array.from([0x5a, 0x2a, 0x4d, 0x18]))
    expect(skippable[0]?.signatureId).toBe('zstd-skippable')
    expect(skippable[0]?.matchedHex).toBe('5A2A4D18')
  })

  it('exposes a consistent registry and resolves ids', () => {
    expect(DEEP_SIGNATURE_COUNT).toBe(DEEP_SIGNATURES.length)
    expect(deepSignatureById('fasta-header')?.label).toBe('FASTA sequence')
    expect(deepSignatureById('does-not-exist')).toBeNull()
  })

  it('runs the structural special detectors', () => {
    const stl = concat(new Array<number>(80).fill(0), u32le(1), new Array<number>(50).fill(0))
    expect(isBinaryStl(stl)).toBe(true)
    const asciiStl = concat(ascii('solid model'), new Array<number>(200).fill(0))
    expect(isBinaryStl(asciiStl)).toBe(false)

    const bson = new Array<number>(20).fill(0)
    bson[0] = 20
    bson[4] = 0x02
    expect(looksLikeBson(Uint8Array.from(bson))).toBe(true)
    expect(hasParquetFooter(concat(ascii('PAR1'), new Array<number>(8).fill(0), ascii('PAR1')))).toBe(true)
    expect(detectDwgVersion(concat(ascii('AC1015'), new Array<number>(16).fill(0)))).toBe('AutoCAD 2000')
  })
})

// ---------------------------------------------------------------------------
// Media metadata
// ---------------------------------------------------------------------------

describe('media container metadata', () => {
  it('reads PNG IHDR geometry', () => {
    const inspection = inspectMedia(buildPng(16, 32))
    expect(inspection.kind).toBe('image')
    expect(inspection.container).toBe('png')
    expect(inspection.width).toBe(16)
    expect(inspection.height).toBe(32)
    expect(inspection.streams[0]?.codec).toBe('PNG')
    expect(inspection.streams[0]?.extra['colorType']).toBe('RGB')
  })

  it('counts GIF frames', () => {
    const inspection = inspectMedia(buildGif())
    expect(inspection.container).toBe('gif')
    expect(inspection.formatVersion).toBe('GIF89a')
    expect(inspection.width).toBe(10)
    expect(inspection.height).toBe(20)
    expect(inspection.frameCount).toBe(1)
  })

  it('decodes an MPEG audio frame header', () => {
    const frame = concat([0xff, 0xfb, 0x90, 0x00], new Array<number>(1020).fill(0))
    const inspection = inspectMedia(frame)
    expect(inspection.kind).toBe('audio')
    expect(inspection.container).toBe('mp3')
    expect(inspection.streams[0]?.sampleRate).toBe(44100)
    expect(inspection.streams[0]?.bitrate).toBe(128000)
    expect(inspection.streams[0]?.codec).toContain('Layer III')
  })

  it('parses SVG viewBox geometry from a text head', () => {
    const inspection = inspectMedia(Uint8Array.from(ascii('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100" height="50"></svg>')))
    expect(inspection.container).toBe('svg')
    expect(inspection.width).toBe(100)
    expect(inspection.height).toBe(50)
    expect(inspection.metadata['viewBox']).toBe('0 0 100 50')
  })
})

// ---------------------------------------------------------------------------
// Fonts
// ---------------------------------------------------------------------------

describe('font deep inspection', () => {
  it('walks the sfnt tables of a minimal TTF', () => {
    const result = inspectTtf(buildTtf())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.format).toBe('truetype')
    expect(result.value.names['family']).toBe('TestFont')
    expect(result.value.names['subfamily']).toBe('Regular')
    expect(result.value.version).toBe('Version 1.000')
    expect(result.value.weight).toEqual({ value: 700, name: 'bold' })
    expect(result.value.vendor).toBe('TEST')
    expect(result.value.unitsPerEm).toBe(1000)
    expect(result.value.numGlyphs).toBe(257)
    expect(result.value.bold).toBe(true)
    expect(result.value.italic).toBe(false)
    expect(result.value.fixedPitch).toBe(false)
    expect(result.value.createdYear).toBe(2020)
  })

  it('decodes fixed-point values and the Macintosh epoch helper', () => {
    expect(decodeFixed16x16(0x00018000)).toBe(1.5)
    expect(decodeFixed16x16(0xffffc000)).toBe(-0.25)
    expect(macEpochToDate(2_082_844_800)?.toISOString()).toBe('1970-01-01T00:00:00.000Z')
    expect(macEpochToDate(Number.POSITIVE_INFINITY)).toBeNull()
  })

  it('reads WOFF1 and WOFF2 headers without decoding payload streams', () => {
    const woff1 = concat(
      ascii('wOFF'), u32be(0x00010000), u32be(48), u16be(0), u16be(0),
      u32be(1000), u16be(0), u16be(0),
      u32be(0), u32be(0), u32be(0), u32be(0), u32be(0), [0, 0, 0, 0],
    )
    const r1 = inspectWoff(woff1)
    expect(r1.ok).toBe(true)
    if (r1.ok) {
      expect(r1.value.format).toBe('woff')
      expect(r1.value.flavor).toBe('TrueType (0x00010000)')
      expect(r1.value.totalSfntSize).toBe(1000)
      expect(r1.value.tables).toEqual([])
    }

    const woff2 = concat(
      ascii('wOF2'), u32be(0x00010000), u32be(48), u16be(1), u16be(0),
      u32be(2000), u32be(500), u16be(0), u16be(0),
      u32be(0), u32be(0), u32be(0), u32be(0), u32be(0),
    )
    const r2 = inspectWoff(woff2)
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      expect(r2.value.format).toBe('woff2')
      expect(r2.value.totalCompressedSize).toBe(500)
      expect(r2.value.notes.some((n) => n.includes('brotli stream not inspected'))).toBe(true)
    }
  })
})

// ---------------------------------------------------------------------------
// Executables
// ---------------------------------------------------------------------------

describe('executable deep inspection', () => {
  it('reads an ELF64 header', () => {
    const result = inspectElf(buildElf())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.class).toBe('ELF64')
    expect(result.value.endian).toBe('little')
    expect(result.value.typeId).toBe(2)
    expect(result.value.machineId).toBe(62)
    expect(result.value.entryPoint).toBe('0x1000')
  })

  it('reads a PE32 COFF and optional header', () => {
    const result = inspectPe(buildPe())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.machine).toBe('Intel 386')
    expect(result.value.isExecutableImage).toBe(true)
    expect(result.value.optionalHeaderMagic).toBe('PE32')
    expect(result.value.subsystem).toBe('Windows console (CUI)')
  })

  it('reads a thin Mach-O 64 header', () => {
    const result = inspectMachO(buildMachO())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.magic).toBe('MH_MAGIC_64')
    expect(result.value.architecture).toBe('x86_64')
    expect(result.value.fileType).toBe('executable (MH_EXECUTE)')
    expect(result.value.ncmds).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Office + archive containers
// ---------------------------------------------------------------------------

describe('office and archive deep inspection', () => {
  it('recognizes a ZIP central directory', () => {
    const result = readZipEntries(buildZip([{ name: 'src/main.ts', text: 'export const x = 1;' }]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.entries).toHaveLength(1)
    expect(result.value.entries[0]?.name).toBe('src/main.ts')
    expect(result.value.entries[0]?.method).toBe(0)
    expect(result.value.comment).toBe('')
  })

  it('inspects OOXML core/app properties', () => {
    const zip = buildZip([
      { name: '[Content_Types].xml', text: '<Types/>' },
      { name: 'docProps/core.xml', text: '<cp:coreProperties><dc:title>Deep Report</dc:title><dc:creator>Unit Test</dc:creator></cp:coreProperties>' },
      { name: 'docProps/app.xml', text: '<Properties><Application>Test Suite</Application><Pages>3</Pages><Words>42</Words></Properties>' },
      { name: 'word/document.xml', text: '<w:document/>' },
    ])
    const result = inspectOoxml(zip)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.kind).toBe('ooxml')
    expect(result.value.flavor).toBe('document')
    expect(result.value.formatLabel).toBe('ooxml-word-document')
    expect(result.value.coreProps.title).toBe('Deep Report')
    expect(result.value.coreProps.creator).toBe('Unit Test')
    expect(result.value.appProps.application).toBe('Test Suite')
    expect(result.value.appProps.pages).toBe(3)
    expect(result.value.appProps.words).toBe(42)
    expect(result.value.partCount).toBe(4)
  })

  it('inventories a ZIP, a TAR and a GZIP header', () => {
    const zip = inspectZip(buildZip([{ name: 'src/main.ts', text: 'export const x = 1;' }]))
    expect(zip.ok).toBe(true)
    if (zip.ok) {
      expect(zip.value.format).toBe('zip')
      expect(zip.value.entryCount).toBe(1)
      expect(zip.value.extensions['ts']).toBe(1)
      expect(zip.value.bundleKind).toBe('single-file')
    }

    const tar = inspectTar(buildTar())
    expect(tar.ok).toBe(true)
    if (tar.ok) {
      expect(tar.value.format).toBe('tar')
      expect(tar.value.entryCount).toBe(1)
      expect(tar.value.extensions['txt']).toBe(1)
      expect(tar.value.totalUncompressed).toBe(13)
      expect(tar.value.risks.some((r) => r.kind === 'checksum-mismatch')).toBe(false)
    }

    const gzip = inspectGzip(buildGzip())
    expect(gzip.ok).toBe(true)
    if (gzip.ok) {
      expect(gzip.value.cm).toBe(8)
      expect(gzip.value.osName).toBe('Unix')
      expect(gzip.value.deflateStart).toBe(10)
      expect(gzip.value.isize).toBe(1234)
      expect(gzip.value.inventory.format).toBe('gzip')
    }
  })
})

// ---------------------------------------------------------------------------
// Text probes + dispatch
// ---------------------------------------------------------------------------

describe('text probes and deep dispatch', () => {
  it('fires the npm manifest probe and sniffs a CSV dialect', () => {
    const hits = runTextProbes('{"name":"demo","version":"1.0.0","scripts":{"test":"vitest"}}')
    const npm = hits.find((h) => h.probeId === 'npm-package-manifest')
    expect(npm?.variant).toBe('npm')
    expect(npm?.category).toBe('config')

    const dialect = sniffCsvDialect('name,age,city\nAda,36,London\nBob,41,Oslo\n')
    expect(dialect?.name).toBe('csv')
    expect(dialect?.delimiter).toBe(',')
    expect(dialect?.fieldCount).toBe(3)
  })

  it('dispatches a font and maps archive risk tiers', () => {
    const report = inspectDeepBinary({
      bytes: buildTtf(),
      structuralKind: 'font',
      mime: 'font/ttf',
      extension: 'ttf',
    })
    expect(report).not.toBeNull()
    expect(report?.font?.family).toBe('TestFont')
    expect(report?.executable).toBeNull()

    expect(archiveRiskTier({
      format: 'zip',
      entryCount: 1,
      totalUncompressed: 1,
      ratio: null,
      bundleKind: 'single-file',
      topLevel: [],
      risks: [{ kind: 'zip-bomb', severity: 'critical', detail: 'bomb' }],
    })).toBe(3)
  })
})
