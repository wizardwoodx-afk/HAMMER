/**
 * The app icon — the KUPALO WHEEL.
 *
 * Kupalo (Ivan Kupala) is the Slavic midsummer fire festival; its emblem is
 * the sun-wheel: a straw-laced wheel set alight and rolled down a hill at
 * the solstice, the sun rolling down with the turning year. The mark is
 * that wheel mid-roll — rim and eight spokes in a heat gradient, five flame
 * tongues licking off the top arc, a hub ember at the core, over the dark
 * crest of the hill. It has to read as one sun at 16px in the tray and as a
 * considered object at 512px on the desktop.
 *
 *   node scripts/kupalo-icon.mjs
 *
 * Writes resources/kupalo-icon.png (512px master) and resources/kupalo-icon.ico
 * (multi-size). The shipped icon.ico/icon.png in resources/ are unchanged;
 * electron-builder.yml points win.icon + extraResources at these files
 * (packaged destinations keep the icon.ico/icon.png names the runtime reads).
 */
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const resources = join(root, 'resources')
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
const MASTER = 512

/* ——— palette ——— */
const PLATE_TOP = [0x16, 0x12, 0x22]
const PLATE_BOT = [0x09, 0x08, 0x11]
const GLOW = [0x3a, 0x22, 0x05]
const HILL = [0x1e, 0x16, 0x2a]
const HEAT_TOP = [0xff, 0xd2, 0x3f]
const HEAT_MID = [0xff, 0x9e, 0x2c]
const HEAT_BOT = [0xf0, 0x66, 0x1f]
const FLAME_OUT = [0xff, 0x7a, 0x29]
const FLAME_IN = [0xff, 0xc5, 0x3d]
const HUB = [0xff, 0xe9, 0xb0]
const SPARK = [0xff, 0xb8, 0x4d]

/* ——— geometry (normalized 0..1, y down) ——— */
const CX = 0.5
const CY = 0.45
const R = 0.265
const FLAMES = [
  { ang: 195, len: 0.1 },
  { ang: 232, len: 0.14 },
  { ang: 270, len: 0.165 },
  { ang: 308, len: 0.14 },
  { ang: 345, len: 0.1 }
]
const SPARKS = [
  [0.22, 0.2, 0.011],
  [0.78, 0.16, 0.009],
  [0.84, 0.3, 0.013],
  [0.16, 0.34, 0.009],
  [0.7, 0.09, 0.008]
]

const clamp01 = (v) => Math.min(1, Math.max(0, v))
const mix = (a, b, t) => a + (b - a) * t
const mix3 = (c1, c2, t) => [mix(c1[0], c2[0], t), mix(c1[1], c2[1], t), mix(c1[2], c2[2], t)]

function heatColor(y) {
  const t = clamp01((y - (CY - R)) / (2 * R))
  return t < 0.5 ? mix3(HEAT_TOP, HEAT_MID, t * 2) : mix3(HEAT_MID, HEAT_BOT, (t - 0.5) * 2)
}

function roundedRectDist(x, y, inset, radius) {
  const qx = Math.abs(x - 0.5) - (0.5 - inset - radius)
  const qy = Math.abs(y - 0.5) - (0.5 - inset - radius)
  const ax = Math.max(qx, 0)
  const ay = Math.max(qy, 0)
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - radius
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : clamp01(((px - ax) * dx + (py - ay) * dy) / len2)
  return { d: Math.hypot(px - (ax + dx * t), py - (ay + dy * t)), t }
}

/** Color (and alpha) at one normalized point. small=true thickens strokes. */
function sample(x, y, thicken) {
  /* plate */
  if (roundedRectDist(x, y, 0.035, 0.2) > 0) return [0, 0, 0, 0]
  let col = mix3(PLATE_TOP, PLATE_BOT, clamp01((y - 0.05) / 0.9))

  const dx = x - CX
  const dy = y - CY
  const distC = Math.hypot(dx, dy)

  /* warm glow behind the wheel */
  const glowT = clamp01(1 - distC / 0.38)
  col = mix3(col, GLOW, glowT * glowT * 0.55)

  /* hill crest the wheel rolls over */
  const hillD = Math.hypot((x - 0.5) / 0.95, (y - 1.42) / 0.64)
  if (hillD < 1) col = HILL

  if (distC > 0.58) {
    /* sparks still show outside the wheel's neighborhood */
    for (const [sx, sy, sr] of SPARKS) {
      if (Math.hypot(x - sx, y - sy) < sr) return [...SPARK, 255]
    }
    return [...col, 255]
  }

  const ang = (Math.atan2(dy, dx) * 180) / Math.PI

  /* flame tongues on the top arc (drawn first, rim paints over their bases) */
  for (const flame of FLAMES) {
    const fa = (flame.ang * Math.PI) / 180
    const ux = Math.cos(fa)
    const uy = Math.sin(fa)
    const rx = x - (CX + ux * (R - 0.015))
    const ry = y - (CY + uy * (R - 0.015))
    const u = rx * ux + ry * uy
    const v = rx * -uy + ry * ux
    if (u < -0.02 || u > flame.len) continue
    const t = clamp01(u / flame.len)
    const half = 0.036 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.06)), 0.8) * thicken
    if (Math.abs(v) <= half) {
      const inner = t > 0.12 && t < 0.72 && Math.abs(v) < half * 0.45
      col = inner ? FLAME_IN : FLAME_OUT
    }
  }

  const heat = heatColor(y)
  const rimHalf = 0.027 * thicken
  const spokeHalf = (t) => (0.021 - 0.008 * t) * thicken

  /* spokes */
  for (let i = 0; i < 8; i++) {
    const a = (((22.5 + i * 45) % 360) * Math.PI) / 180
    const ax = CX + Math.cos(a) * 0.032
    const ay = CY + Math.sin(a) * 0.032
    const bx = CX + Math.cos(a) * (R - 0.012)
    const by = CY + Math.sin(a) * (R - 0.012)
    const { d, t } = distToSegment(x, y, ax, ay, bx, by)
    if (d <= spokeHalf(t)) col = heat
  }

  /* rim */
  if (Math.abs(distC - R) <= rimHalf) col = heat

  /* hub + ember core */
  if (distC <= 0.05 * thicken) col = HUB
  if (distC <= 0.021 * thicken) col = HEAT_MID

  /* sparks */
  for (const [sx, sy, sr] of SPARKS) {
    if (Math.hypot(x - sx, y - sy) < sr) col = SPARK
  }

  return [...col, 255]
}

function render(size) {
  const ss = size >= 128 ? 3 : 2
  const thicken = size < 48 ? 1.5 : size < 96 ? 1.25 : 1
  const rgba = Buffer.alloc(size * size * 4)
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const nx = (px + (sx + 0.5) / ss) / size
          const ny = (py + (sy + 0.5) / ss) / size
          const c = sample(nx, ny, thicken)
          r += c[0]
          g += c[1]
          b += c[2]
          a += c[3]
        }
      }
      const n = ss * ss
      const o = (py * size + px) * 4
      rgba[o] = Math.round(r / n)
      rgba[o + 1] = Math.round(g / n)
      rgba[o + 2] = Math.round(b / n)
      rgba[o + 3] = Math.round(a / n)
    }
  }
  return rgba
}

/* ——— PNG encoder (zlib deflate + crc32 chunks) ——— */
const crcTable = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (let n = 0; n < buffer.length; n++) c = crcTable[(c ^ buffer[n]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function png(width, height, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function ico(entries) {
  const head = Buffer.alloc(6)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(entries.length, 4)
  const directory = Buffer.alloc(16 * entries.length)
  let offset = 6 + directory.length
  const bodies = []
  entries.forEach((entry, i) => {
    const at = i * 16
    directory[at] = entry.size >= 256 ? 0 : entry.size
    directory[at + 1] = entry.size >= 256 ? 0 : entry.size
    directory[at + 2] = 0
    directory[at + 3] = 0
    directory.writeUInt16LE(1, at + 4)
    directory.writeUInt16LE(32, at + 6)
    directory.writeUInt32LE(entry.data.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    bodies.push(entry.data)
    offset += entry.data.length
  })
  return Buffer.concat([head, directory, ...bodies])
}

const master = png(MASTER, MASTER, render(MASTER))
writeFileSync(join(resources, 'kupalo-icon.png'), master)

const entries = ICO_SIZES.map((size) => ({
  size,
  data: size === MASTER ? master : png(size, size, render(size))
}))
writeFileSync(join(resources, 'kupalo-icon.ico'), ico(entries))

console.log(`kupalo-icon.png ${master.length} bytes; kupalo-icon.ico sizes ${ICO_SIZES.join(',')}`)
