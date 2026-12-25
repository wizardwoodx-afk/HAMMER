/**
 * The icon codec, shared by the icon generators.
 *
 *     node scripts/brand-assets.mjs      # regenerates the shipped icon
 *
 * This file used to draw an icon of its own. It no longer does: one mark, one
 * generator. The shipped icon is the Lamp, made by `scripts/icon/generate-icon.mjs`,
 * and running this file simply runs that generator so no second artwork can
 * overwrite it.
 *
 * What stays here is the raster codec the generators share — PNG and .ico
 * encoding plus a box resampler — written against `node:zlib` alone because the
 * build host has no ImageMagick and the tree carries no imaging dependency.
 */
import { deflateSync } from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** Sizes packed into resources/icon.ico. Windows picks the closest match. */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

// ---------------------------------------------------------------- PNG write

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const body = Buffer.alloc(8 + data.length + 4)
  body.writeUInt32BE(data.length, 0)
  body.write(type, 4, 'ascii')
  data.copy(body, 8)
  body.writeUInt32BE(crc32(body.subarray(4, 8 + data.length)), 8 + data.length)
  return body
}

function encodePNG({ width, height, data }) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    data.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// -------------------------------------------------------------------- resize

/**
 * Separable box (area-average) resample, preceded by halving steps.
 *
 * The halving matters: a single box pass from 1600px to 16px keeps one source
 * pixel out of every hundred, which turns fine detail into mush. Halving first
 * means every final pass averages at most about two pixels per axis.
 */
function resize(image, targetWidth, targetHeight) {
  let { width, height, data } = image
  while (width / 2 >= targetWidth && height / 2 >= targetHeight) {
    const result = box(data, width, height, Math.max(1, width >> 1), Math.max(1, height >> 1))
    width = result.width
    height = result.height
    data = result.data
  }
  const final = box(data, width, height, targetWidth, targetHeight)
  return final
}

function box(src, sw, sh, dw, dh) {
  const horizontal = new Float64Array(dw * sh * 4)
  const xRatio = sw / dw
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dw; x++) {
      const start = x * xRatio
      const end = Math.min(sw, start + xRatio)
      const first = Math.floor(start)
      const last = Math.min(sw - 1, Math.ceil(end) - 1)
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let weight = 0
      for (let i = first; i <= last; i++) {
        const w = Math.min(end, i + 1) - Math.max(start, i)
        const o = (y * sw + i) * 4
        r += src[o] * w
        g += src[o + 1] * w
        b += src[o + 2] * w
        a += src[o + 3] * w
        weight += w
      }
      const t = (y * dw + x) * 4
      horizontal[t] = r / weight
      horizontal[t + 1] = g / weight
      horizontal[t + 2] = b / weight
      horizontal[t + 3] = a / weight
    }
  }

  const out = Buffer.alloc(dw * dh * 4)
  const yRatio = sh / dh
  for (let y = 0; y < dh; y++) {
    const start = y * yRatio
    const end = Math.min(sh, start + yRatio)
    const first = Math.floor(start)
    const last = Math.min(sh - 1, Math.ceil(end) - 1)
    for (let x = 0; x < dw; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let weight = 0
      for (let j = first; j <= last; j++) {
        const w = Math.min(end, j + 1) - Math.max(start, j)
        const o = (j * dw + x) * 4
        r += horizontal[o] * w
        g += horizontal[o + 1] * w
        b += horizontal[o + 2] * w
        a += horizontal[o + 3] * w
        weight += w
      }
      const t = (y * dw + x) * 4
      out[t] = Math.round(r / weight)
      out[t + 1] = Math.round(g / weight)
      out[t + 2] = Math.round(b / weight)
      out[t + 3] = Math.round(a / weight)
    }
  }
  return { width: dw, height: dh, data: out }
}

// ----------------------------------------------------------------- ICO write

/**
 * A single .ico entry in the classic BMP form: a BITMAPINFOHEADER whose height
 * is doubled for the AND mask, bottom-up BGRA pixels, then the 1bpp mask.
 *
 * PNG-compressed entries are legal from Vista onwards, but Explorer's icon
 * extraction path has never been reliable about them for executables and
 * shortcuts, and a shell that cannot read the entry falls back to a generic
 * page. The small sizes — the ones that actually live in a taskbar — are
 * therefore written as BMP, and only the 256px entry uses PNG, where the
 * compression is worth it and the reader is modern.
 */
function encodeBMPImage(image) {
  const { width, height, data } = image
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(width, 4)
  header.writeInt32LE(height * 2, 8)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(0, 16)

  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const sourceRow = height - 1 - y
    for (let x = 0; x < width; x++) {
      const s = (sourceRow * width + x) * 4
      const d = (y * width + x) * 4
      pixels[d] = data[s + 2]
      pixels[d + 1] = data[s + 1]
      pixels[d + 2] = data[s]
      pixels[d + 3] = data[s + 3]
    }
  }

  // An all-zero AND mask means "draw every pixel"; the alpha channel does the
  // actual shaping.
  const maskRowBytes = Math.ceil(width / 32) * 4
  return Buffer.concat([header, pixels, Buffer.alloc(maskRowBytes * height)])
}

/** Pack per-size entries into an .ico directory. Each body is PNG or BMP bytes. */
function encodeICO(entries) {
  const headerSize = 6 + entries.length * 16
  let offset = headerSize
  const directory = Buffer.alloc(headerSize)
  directory.writeUInt16LE(0, 0)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(entries.length, 4)

  const bodies = []
  entries.forEach((entry, index) => {
    const record = 6 + index * 16
    directory[record] = entry.size === 256 ? 0 : entry.size
    directory[record + 1] = entry.size === 256 ? 0 : entry.size
    directory[record + 2] = 0
    directory[record + 3] = 0
    directory.writeUInt16LE(1, record + 4)
    directory.writeUInt16LE(32, record + 6)
    directory.writeUInt32LE(entry.body.length, record + 8)
    directory.writeUInt32LE(offset, record + 12)
    offset += entry.body.length
    bodies.push(entry.body)
  })

  return Buffer.concat([directory, ...bodies])
}

export { encodePNG, encodeBMPImage, encodeICO, resize, ICO_SIZES }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'icon', 'generate-icon.mjs')],
    { stdio: 'inherit' }
  )
  process.exit(result.status ?? 1)
}
