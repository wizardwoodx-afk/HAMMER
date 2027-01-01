/**
 * Writes resources/brand/lamp/lamp-master.svg — the vector master of the icon.
 *
 * The tile is a true superellipse (n = 5, continuous curvature like the OS
 * draws it), computed here and never hand-traced. The lamp is exact geometry
 * on top of it; every material is one hue moved in lightness and gold appears
 * once, as the light under the hood.
 *
 *   node scripts/icon/draw-lamp-master.mjs
 *   npm run brand        (then rasterises it into icon.png / icon.ico / tray.png)
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const lampDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'resources', 'brand', 'lamp')

/* the tile: centre 512, half-size 502 (a 1% inset inside the 1024 canvas) */
const N = 5
const HALF = 502
const STEPS = 72
const C = 512

let tile = ''
for (let i = 0; i <= 4 * STEPS; i += 1) {
  const t = (i / (4 * STEPS)) * 2 * Math.PI - Math.PI / 2
  const x = C + HALF * Math.sign(Math.cos(t)) * Math.abs(Math.cos(t)) ** (2 / N)
  const y = C + HALF * Math.sign(Math.sin(t)) * Math.abs(Math.sin(t)) ** (2 / N)
  tile += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
}
tile += 'Z'

/* the hood: an elliptical dome, rx 240 ry 250, resting on y = 536, 22-unit corners */
const R = 22
const theta = Math.asin(R / 250)
const reach = Number((240 * Math.cos(theta)).toFixed(2))
const HOOD = `M ${C - reach} ${536 - R} A 240 250 0 0 1 ${C + reach} ${536 - R} Q 752 536 730 536 L 294 536 Q 272 536 ${C - reach} ${536 - R} Z`

/* the foot: a rounded trapezoid, 188 wide at the top, 228 at the bottom */
const BASE = 'M 446 548 L 578 548 Q 606 548 608.87 575.85 L 622.93 712.16 Q 626 742 596 742 L 428 742 Q 398 742 401.07 712.16 L 415.13 575.85 Q 418 548 446 548 Z'

/* the light that escapes under the hood */
const BAND = 'M 294 536 L 730 536 Q 722 574 700 574 L 324 574 Q 302 574 294 536 Z'

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <!-- THE LAMP — vector master. A bone ceramic mushroom lamp leaning left,
       lit from under its own hood, on an ink ground. One hue per material,
       moved in lightness; one warm accent. Nothing glows but the light. -->
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1C1C23"/>
      <stop offset="0.55" stop-color="#0F0F14"/>
      <stop offset="1" stop-color="#08080B"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="0.4" stop-color="#ffffff" stop-opacity="0.04"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="pool" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#F4C65C" stop-opacity="0.6"/>
      <stop offset="0.55" stop-color="#E9AE3E" stop-opacity="0.2"/>
      <stop offset="1" stop-color="#E9AE3E" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hood" x1="0.22" y1="0" x2="0.62" y2="1">
      <stop offset="0" stop-color="#FFFEFA"/>
      <stop offset="0.5" stop-color="#F5F0E4"/>
      <stop offset="1" stop-color="#E3DAC8"/>
    </linearGradient>
    <linearGradient id="hoodWarm" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.76" stop-color="#F0A63C" stop-opacity="0"/>
      <stop offset="1" stop-color="#F0A63C" stop-opacity="0.46"/>
    </linearGradient>
    <linearGradient id="base" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#F7DFB4"/>
      <stop offset="0.32" stop-color="#FAF6ED"/>
      <stop offset="1" stop-color="#DFD6C2"/>
    </linearGradient>
    <linearGradient id="light" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFE4A6"/>
      <stop offset="1" stop-color="#EF9828"/>
    </linearGradient>
    <filter id="hoodShadow" x="-25%" y="-25%" width="150%" height="170%">
      <feDropShadow dx="0" dy="16" stdDeviation="18" flood-color="#1C0F04" flood-opacity="0.52"/>
    </filter>
    <filter id="soft" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="22"/></filter>
    <filter id="soft14" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="14"/></filter>
    <clipPath id="hoodClip"><path d="${HOOD}"/></clipPath>
  </defs>

  <path d="${tile}" fill="url(#tile)"/>
  <path d="${tile}" fill="none" stroke="url(#rim)" stroke-width="3"/>

  <g transform="translate(512 536) scale(1.14) translate(-512 -536)">
    <ellipse cx="512" cy="758" rx="272" ry="54" fill="url(#pool)"/>
    <ellipse cx="512" cy="748" rx="132" ry="17" fill="#000000" opacity="0.58" filter="url(#soft14)"/>
    <g transform="rotate(-9 512 742)">
      <path d="${BASE}" fill="url(#base)"/>
      <ellipse cx="512" cy="566" rx="254" ry="36" fill="#F5B24A" opacity="0.62" filter="url(#soft)"/>
      <path d="${BAND}" fill="url(#light)"/>
      <path d="${HOOD}" fill="url(#hood)" filter="url(#hoodShadow)"/>
      <path d="${HOOD}" fill="url(#hoodWarm)"/>
      <ellipse cx="428" cy="378" rx="98" ry="46" transform="rotate(-16 428 378)" fill="#ffffff" opacity="0.55" filter="url(#soft)" clip-path="url(#hoodClip)"/>
    </g>
  </g>
</svg>
`

writeFileSync(join(lampDir, 'lamp-master.svg'), svg)
console.log(`wrote ${join(lampDir, 'lamp-master.svg')} (${svg.length} bytes)`)
