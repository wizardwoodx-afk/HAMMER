/**
 * The app icon: THE LAMP.
 *
 * A small mushroom lamp that looks back at you. Lit from under its own hood,
 * on a plum ground.
 *
 * - 48px and up: the painted master, `resources/brand/lamp/lamp-1024.png`.
 * - 16 to 32px: a drawn version with no face and no texture, because at that
 *   size two eyes are two dirty pixels. `lamp-small.svg`.
 * - tray.png: the silhouette alone, one colour, no ground. `lamp-tray.svg`.
 *
 * The sources are scaled by Chromium (Playwright is already a dev dependency),
 * so there is no image library to install.
 *
 *   npx playwright install chromium   (once)
 *   node scripts/icon/generate-icon.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { encodeBMPImage, encodeICO, encodePNG, ICO_SIZES } from '../brand-assets.mjs'

const resources = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'resources')
const source = (name, type) =>
  `data:${type};base64,${readFileSync(join(resources, 'brand', 'lamp', name)).toString('base64')}`

const PAINTED = source('lamp-1024.png', 'image/png')
const DRAWN = source('lamp-small.svg', 'image/svg+xml')
const TRAY = source('lamp-tray.svg', 'image/svg+xml')
/** Below this the drawn version is used. */
const PAINTED_FROM = 48

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
const page = await browser.newPage()

/** Halves until it is close, then lands on the size: one big step goes soft and jagged. */
async function raster(url, size) {
  const data = await page.evaluate(
    async ({ url, size }) => {
      const image = new Image()
      image.src = url
      await image.decode()
      let from = image
      let at = image.naturalWidth
      const draw = (to) => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = to
        const context = canvas.getContext('2d')
        context.imageSmoothingQuality = 'high'
        context.drawImage(from, 0, 0, to, to)
        from = canvas
        at = to
        return context
      }
      if (!url.startsWith('data:image/svg')) while (at / 2 > size) draw(Math.round(at / 2))
      return Array.from(draw(size).getImageData(0, 0, size, size).data)
    },
    { url, size }
  )
  return { width: size, height: size, data: Buffer.from(data) }
}

const entries = []
for (const size of ICO_SIZES) {
  const image = await raster(size >= PAINTED_FROM ? PAINTED : DRAWN, size)
  entries.push({ size, body: size >= 256 ? encodePNG(image) : encodeBMPImage(image) })
}
writeFileSync(join(resources, 'icon.png'), encodePNG(await raster(PAINTED, 1024)))
writeFileSync(join(resources, 'icon.ico'), encodeICO(entries))
writeFileSync(join(resources, 'tray.png'), encodePNG(await raster(TRAY, 32)))
await browser.close()
console.log(`wrote icon.png, icon.ico (${ICO_SIZES.join(', ')}) and tray.png`)
