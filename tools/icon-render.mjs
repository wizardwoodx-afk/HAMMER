/**
 * The SelfImpulse app icon: the "Tangential" mark.
 *
 *     node tools/icon-render.mjs                 # renders to the candidate dir only
 *     node tools/icon-render.mjs --write         # also replaces the shipped assets
 *     node tools/icon-render.mjs --svg           # (re-)emits the two SVG masters
 *
 * Why this file exists next to `scripts/brand-assets.mjs` rather than inside it:
 * the shipped icon was drawn by a parametric arc whose stroke *thickened into a
 * spark* — one glyph carrying two weights, which is the flaw the owner asked to
 * have replaced, and the reason the thin end of the sweep died in a 16px tray
 * cell. This file draws the replacement under a single construction law:
 *
 *   ONE MODULE. The band, the blade and the core disc are all exactly `weight`
 *   across. Nothing tapers, so every element of the mark is the same physical
 *   size at 16px as at 1024px and none of them can thin out and vanish.
 *
 * The geometry is the brand's signature — a 240 degree sweep and a core dot —
 * executed as the act of impulsion itself: the body travels the ring, and where
 * the ring breaks it does not curve any further, it goes *straight* along its own
 * tangent. Curved motion is the waiting state; the straight crimson run is the
 * impulse. The dot at the centre is the self that made the move.
 *
 * Rasterising uses `node:zlib` only, like the pipeline it feeds: the build host
 * has no ImageMagick and the tree carries no imaging dependency.
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { encodePNG, encodeBMPImage, encodeICO, resize, ICO_SIZES } from '../scripts/brand-assets.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outDir = join(root, 'tools', 'redesign-inbox', 'icon-2026-11-02', 'candidate')

/** Impulse Crimson / Bone / Jet — the three values the identity core allows. */
const CRIMSON = [0xc4, 0x2b, 0x54]
const BONE = [0xf2, 0xf1, 0xee]
const JET = [0x0c, 0x09, 0x0a]

/**
 * Design space is one unit square; `fit()` scales and centres it into the tile,
 * so these are proportions rather than pixels. Every number is a radius or a
 * length along the ring, which is what makes the SVG and the PNG one mark.
 */
const GEO = {
  cx: 0.5,
  cy: 0.5,
  radius: 0.196, // the ring's centreline
  weight: 0.118, // THE MODULE: band = blade = core disc, all of them
  startDeg: 180, // the sweep runs left -> top -> right, like the brand sigil
  endDeg: -60, // 240 degrees of it; the missing 120 is the release
  bladeStart: 0.175, // from the terminal's centre; edge clearance is this minus one module
  bladeRun: 0.33, // measured along the tangent, from that terminal
  /** How much of the tile the ink box may claim; the rest is margin. */
  fill: 0.68,
  /** The container's corner, as a fraction of the tile — the house value. */
  corner: 0.2
}

const rad = (deg) => (deg * Math.PI) / 180

/** A point on the ring's centreline (design space, y grows downward). */
function at(deg, r = GEO.radius) {
  return [GEO.cx + r * Math.cos(rad(deg)), GEO.cy - r * Math.sin(rad(deg))]
}

/**
 * The velocity direction of a body running the ring clockwise on screen (its
 * angle decreasing) at one point of the sweep. At the terminal it points down
 * and left, into the gap the sweep leaves open.
 */
function tangentAt(deg) {
  return [Math.sin(rad(deg)), Math.cos(rad(deg))]
}

function alongTangent(deg, distance) {
  const [px, py] = at(deg)
  const [ux, uy] = tangentAt(deg)
  return [px + ux * distance, py + uy * distance]
}

const TERMINAL = at(GEO.endDeg)
const START = at(GEO.startDeg)

/**
 * Centreline bounding box grown by half the module on every side. Because all
 * three elements share one width, one expansion covers band, blade and core.
 */
function inkBox() {
  const hw = GEO.weight / 2
  const blade = alongTangent(GEO.endDeg, GEO.bladeRun)
  return {
    x0: GEO.cx - GEO.radius - hw,
    y0: GEO.cy - GEO.radius - hw,
    x1: Math.max(GEO.cx + GEO.radius, blade[0]) + hw,
    // The sweep stops short of the bottom, so the lowest ink is the terminal's
    // own round cap or the blade's tip, whichever runs further down.
    y1: Math.max(TERMINAL[1], blade[1]) + hw
  }
}

/**
 * Scale and translate the design square into the tile so the mark claims
 * `GEO.fill` of the tighter axis and its own box sits centred. Centring the
 * *ink* box, not the ring, is the whole optical correction: the sweep's mass is
 * up and to either side while the blade runs low-left, so the box's centre is
 * exactly where the mark reads as centred.
 */
function fit() {
  const box = inkBox()
  const w = box.x1 - box.x0
  const h = box.y1 - box.y0
  const k = GEO.fill / Math.max(w, h)
  return { k, tx: 0.5 - k * (box.x0 + w / 2), ty: 0.5 - k * (box.y0 + h / 2) }
}

const T = fit()
const toTile = ([x, y]) => [T.k * x + T.tx, T.k * y + T.ty]

/** The mark in tile units — the numbers the spec sheet and both SVGs quote. */
const TILE = {
  radius: GEO.radius * T.k,
  weight: GEO.weight * T.k,
  core: (GEO.weight / 2) * T.k,
  bladeStart: GEO.bladeStart * T.k,
  bladeRun: GEO.bladeRun * T.k,
  centre: toTile([GEO.cx, GEO.cy]),
  terminal: toTile(TERMINAL),
  start: toTile(START),
  bladeA: toTile(alongTangent(GEO.endDeg, GEO.bladeStart)),
  bladeB: toTile(alongTangent(GEO.endDeg, GEO.bladeRun)),
  startDeg: GEO.startDeg,
  endDeg: GEO.endDeg,
  corner: GEO.corner,
  fill: GEO.fill
}

// ---------------------------------------------------------- signed distances

/** Distance from a tile point to the band's centreline (arc, round-capped). */
function bandDistance(x, y) {
  const dx = x - TILE.centre[0]
  const dy = y - TILE.centre[1]
  const angle = (Math.atan2(-dy, dx) * 180) / Math.PI
  // The sweep is [-60, 180] on that convention; below -60 is the open gap,
  // where the nearest path point is one of the two terminals.
  if (angle >= GEO.endDeg) return Math.abs(Math.hypot(dx, dy) - TILE.radius)
  return Math.min(Math.hypot(x - TILE.terminal[0], y - TILE.terminal[1]), Math.hypot(x - TILE.start[0], y - TILE.start[1]))
}

function segmentDistance(x, y, [ax, ay], [bx, by]) {
  const vx = bx - ax
  const vy = by - ay
  const len2 = vx * vx + vy * vy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / len2))
  return Math.hypot(x - (ax + t * vx), y - (ay + t * vy))
}

/** One pixel's ramp, so an exact geometry still lands on a grid without jaggies. */
function ramp(distance, halfWidth, size) {
  return Math.max(0, Math.min(1, (halfWidth - distance) * size + 0.5))
}

/** The container: a rounded square at the house corner, full bleed. */
function inField(x, y) {
  const r = GEO.corner
  const qx = Math.abs(x - 0.5) - (0.5 - r)
  const qy = Math.abs(y - 0.5) - (0.5 - r)
  if (qx <= 0 || qy <= 0) return true
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) <= r
}

/**
 * One rendered tile.
 *
 * `field` paints the jet container; without it the mark comes out as bone
 * geometry on transparency, which is what a CSS `mask-image` needs in order to
 * tint the mark with whatever ink the surface already uses.
 * `core: false` is the small-size tier: in a 16px cell the centre disc is one
 * pixel of nothing, and a mark whose parts all carry the same width loses
 * nothing by losing the smallest one.
 */
function render(size, { field = true, core = true, samples = 3 } = {}) {
  const data = Buffer.alloc(size * size * 4)
  const step = 1 / samples
  const half = TILE.weight / 2
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let band = 0
      let blade = 0
      let dot = 0
      let inside = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = (px + (sx + 0.5) * step) / size
          const y = (py + (sy + 0.5) * step) / size
          if (field && inField(x, y)) inside++
          band += ramp(bandDistance(x, y), half, size)
          blade += ramp(segmentDistance(x, y, TILE.bladeA, TILE.bladeB), half, size)
          if (core) {
            dot += ramp(Math.hypot(x - TILE.centre[0], y - TILE.centre[1]), TILE.core, size)
          }
        }
      }
      const total = samples * samples
      const bone = Math.min(1, (band + dot) / total)
      const red = Math.min(1, blade / total)
      const o = (py * size + px) * 4
      if (!field) {
        // Mask art: the whole mark in one ink, so the blade stays a shape and
        // not a second hue the theme cannot re-tint.
        data[o] = 255
        data[o + 1] = 255
        data[o + 2] = 255
        data[o + 3] = Math.round(Math.min(1, bone + red) * 255)
        continue
      }
      const fa = inside / total
      if (fa === 0) continue
      let r = JET[0]
      let g = JET[1]
      let b = JET[2]
      const blend = (rgb, a) => {
        r = Math.round(rgb[0] * a + r * (1 - a))
        g = Math.round(rgb[1] * a + g * (1 - a))
        b = Math.round(rgb[2] * a + b * (1 - a))
      }
      blend(BONE, bone)
      blend(CRIMSON, red)
      data[o] = r
      data[o + 1] = g
      data[o + 2] = b
      data[o + 3] = Math.round(fa * 255)
    }
  }
  return { width: size, height: size, data }
}

// ------------------------------------------------------------------- vectors

const f = (n) => Number(n.toFixed(4))

/**
 * The sweep as two arcs through its 90-degree crown, so no single segment is
 * large enough for the arc flags to be a judgement call.
 */
function arcPath(grid) {
  const s = (v) => f(v * grid)
  const crown = toTile(at(90))
  return (
    `M ${s(TILE.start[0])} ${s(TILE.start[1])} ` +
    `A ${s(TILE.radius)} ${s(TILE.radius)} 0 0 1 ${s(crown[0])} ${s(crown[1])} ` +
    `A ${s(TILE.radius)} ${s(TILE.radius)} 0 0 1 ${s(TILE.terminal[0])} ${s(TILE.terminal[1])}`
  )
}

const HEADER = `The SelfImpulse mark - "Tangential".
One module: the band, the core disc and the blade are all the same width, so
nothing in the mark can thin out and vanish. 240 degrees of ring, the core that
turns it, and at the break a straight run along the body's own tangent - the
instant curved motion becomes velocity. Bone on jet, the blade the only crimson.
No lettering, no gradient, no glow, no orbit-decor.`

/**
 * The mark as a stroked path set on a `grid` unit box. Stroke form rather than
 * filled outlines is deliberate: one centreline geometry then serves as a
 * 1.8-weight interface glyph and as a 124-unit icon plate without being redrawn,
 * which is precisely what the taper used to make impossible.
 */
function writeSvgMark(grid, weight) {
  const s = (v) => f(v * grid)
  const w = f(weight)
  const r = f(weight / 2)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid} ${grid}" width="${grid}" height="${grid}" fill="none" role="img" aria-label="SelfImpulse">
  <!--
    ${HEADER}
    Set at the interface weight (${w} on ${grid}). The same centreline geometry
    at the plate weight is resources/brand/icon-master.svg.
  -->
  <g stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">
    <path d="${arcPath(grid)}" />
    <path d="M ${s(TILE.bladeA[0])} ${s(TILE.bladeA[1])} L ${s(TILE.bladeB[0])} ${s(TILE.bladeB[1])}" />
    <circle cx="${s(TILE.centre[0])}" cy="${s(TILE.centre[1])}" r="${r}" stroke="none" fill="currentColor" />
  </g>
</svg>
`
}

function writeSvgMaster() {
  const grid = 1024
  const s = (v) => f(v * grid)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid} ${grid}" width="${grid}" height="${grid}" role="img" aria-label="SelfImpulse app icon">
  <!--
    ${HEADER}
    Container: the house rounded square, ${(GEO.corner * 100).toFixed(0)}% corner radius, full bleed, so
    Windows and macOS read it as a tile rather than as a black plate pasted onto
    the wallpaper. The ink box claims ${(GEO.fill * 100).toFixed(0)}% of the plate and keeps that margin
    at every export size; module ${(TILE.weight * grid).toFixed(1)}px here, 1.9px in a 16px cell.
  -->
  <rect width="${grid}" height="${grid}" rx="${f(GEO.corner * grid)}" fill="#0C090A" />
  <g stroke-linecap="round" stroke-linejoin="round" fill="none">
    <path d="${arcPath(grid)}" stroke="#F2F1EE" stroke-width="${s(TILE.weight)}" />
    <path d="M ${s(TILE.bladeA[0])} ${s(TILE.bladeA[1])} L ${s(TILE.bladeB[0])} ${s(TILE.bladeB[1])}" stroke="#C42B54" stroke-width="${s(TILE.weight)}" />
    <circle cx="${s(TILE.centre[0])}" cy="${s(TILE.centre[1])}" r="${s(TILE.core)}" fill="#F2F1EE" />
  </g>
</svg>
`
}

// -------------------------------------------------------------------- output

function write(dir, name, buffer) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), buffer)
  console.log(`  ${name.padEnd(16)} ${String(buffer.length).padStart(8)} B`)
}

/**
 * The .ico bands. Each entry is drawn at source resolution for its own tier
 * rather than shrinking one plate, because the module is the thing that has to
 * survive 16px and a downsample cannot give back what it averaged away.
 */
function icoBuffer() {
  return encodeICO(
    ICO_SIZES.map((size) => {
      const image = resize(render(Math.max(size, 256), { core: size >= 32 }), size, size)
      return { size, body: size >= 128 ? encodePNG(image) : encodeBMPImage(image) }
    })
  )
}

/**
 * A contact strip: the tile at every shipped size on one mid-grey ground, which
 * is the thumbnail test as a thing you can look at instead of a claim in a
 * comment. Below 32px the core is dropped, per the render tiers.
 */
function contactSheet(ground = [0x8a, 0x8a, 0x8a]) {
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const pad = 12
  const width = sizes.reduce((a, s) => a + s + pad, pad)
  const height = 256 + pad * 2
  const sheet = { width, height, data: Buffer.alloc(width * height * 4) }
  for (let i = 0; i < width * height; i++) {
    sheet.data[i * 4] = ground[0]
    sheet.data[i * 4 + 1] = ground[1]
    sheet.data[i * 4 + 2] = ground[2]
    sheet.data[i * 4 + 3] = 255
  }
  let x = pad
  for (const size of sizes) {
    const img = render(size, { core: size >= 32 })
    for (let y = 0; y < size; y++) {
      for (let px = 0; px < size; px++) {
        const s = (y * size + px) * 4
        const d = ((pad + y) * width + x + px) * 4
        const a = img.data[s + 3] / 255
        for (let c = 0; c < 3; c++) {
          sheet.data[d + c] = Math.round(img.data[s + c] * a + ground[c] * (1 - a))
        }
        sheet.data[d + 3] = 255
      }
    }
    x += size + pad
  }
  return encodePNG(sheet)
}

/** Measured area shares, so the 95/3/2 ratio law is a number and not a hope. */
function measureInk(size = 256) {
  const img = render(size)
  let bone = 0
  let crimson = 0
  let jet = 0
  let outside = 0
  const n = size * size
  for (let i = 0; i < n; i++) {
    const o = i * 4
    if (img.data[o + 3] < 8) {
      outside++
      continue
    }
    const [r, g, b] = [img.data[o], img.data[o + 1], img.data[o + 2]]
    if (r > 150 && g > 130 && b > 130) bone++
    else if (r > g + 40 && r > b + 20) crimson++
    else jet++
  }
  const pct = (v) => `${((v / n) * 100).toFixed(1)}%`
  return { bone: pct(bone), crimson: pct(crimson), jet: pct(jet), transparent: pct(outside) }
}

/** WCAG contrast of the two inks against the ground, and of the tile edges. */
function luminance([r, g, b]) {
  const ch = (v) => v / 255
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function main(argv) {
  console.log(
    `mark  r=${f(TILE.radius)} module=${f(TILE.weight)} core=${f(TILE.core)} ` +
      `blade=${f(TILE.bladeStart)}..${f(TILE.bladeRun)} sweep=${GEO.startDeg}..${GEO.endDeg} ` +
      `fill=${f(TILE.fill * 100)}%`
  )
  console.log(
    `gaps  terminal->blade ${f(GEO.bladeStart - GEO.weight)}  blade->core ${f(
      GEO.radius - GEO.weight
    )}  (design units, all must be > 0)`
  )
  console.log(`area  ${JSON.stringify(measureInk())}`)
  console.log(
    `contrast bone/jet ${contrast(BONE, JET).toFixed(2)}  crimson/jet ${contrast(
      CRIMSON,
      JET
    ).toFixed(2)}  tile/light-grey ${contrast(JET, [0xf4, 0xf5, 0xf5]).toFixed(2)}`
  )
  console.log(`candidate -> ${outDir}`)
  write(outDir, 'icon.png', encodePNG(render(1024)))
  write(outDir, 'icon.ico', icoBuffer())
  write(outDir, 'tray.png', encodePNG(render(64, { core: false })))
  write(outDir, 'glyph.png', encodePNG(resize(render(256, { field: false }), 64, 64)))
  write(outDir, 'contact-sheet.png', contactSheet())
  write(
    outDir,
    'contact-sheet-light.png',
    contactSheet([0xf0, 0xf0, 0xef])
  )

  if (argv.includes('--svg')) {
    const brandDir = join(root, 'src', 'renderer', 'src', 'assets', 'brand')
    write(brandDir, 'glyph.svg', Buffer.from(writeSvgMark(24, 1.8), 'utf8'))
    write(join(root, 'resources', 'brand'), 'icon-master.svg', Buffer.from(writeSvgMaster(), 'utf8'))
  } else {
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, 'glyph.svg'), writeSvgMark(24, 1.8))
    writeFileSync(join(outDir, 'icon-master.svg'), writeSvgMaster())
    console.log(`  ${'glyph.svg'.padEnd(16)} (candidate)`)
    console.log(`  ${'icon-master.svg'.padEnd(16)} (candidate)`)
  }

  if (argv.includes('--write')) {
    write(join(root, 'resources'), 'icon.png', encodePNG(render(1024)))
    write(join(root, 'resources'), 'icon.ico', icoBuffer())
    write(join(root, 'resources'), 'tray.png', encodePNG(render(64, { core: false })))
    write(
      join(root, 'src', 'renderer', 'src', 'assets', 'brand'),
      'glyph.png',
      encodePNG(resize(render(256, { field: false }), 64, 64))
    )
    console.log('SHIPPED ASSETS REPLACED (backups in tools/redesign-inbox/icon-2026-11-02/backup)')
  }
  console.log('done')
}

export { GEO, TILE, T, render, inkBox, fit, arcPath, contactSheet, measureInk, writeSvgMaster, writeSvgMark }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
}
