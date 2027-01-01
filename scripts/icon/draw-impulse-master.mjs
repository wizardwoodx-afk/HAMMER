/**
 * Writes the new non-generic SelfImpulse vector masters:
 *   - resources/brand/impulse/impulse-master.svg  (>= 48px, 1024x1024)
 *   - resources/brand/impulse/impulse-small.svg   (16-32px crisp simplified)
 *   - resources/brand/impulse/impulse-tray.svg    (monochrome silhouette)
 *
 * Concept: "THE IMPULSE MARK" — machined matte-obsidian superellipse tile
 * bearing a precision 3x3 agent matrix connected by a bold sculpted diagonal
 * vector arc from a quiet core node to a single live champagne-amber beacon.
 * Zero purple/blue glow, zero generic lamp/robot/sparkle clichés.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'resources', 'brand', 'impulse')
mkdirSync(outDir, { recursive: true })

/* Superellipse (n = 5) continuous-curvature app tile */
const N = 5
const HALF = 496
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

/* Precision 3x3 coordinates */
const xs = [292, 512, 732]
const ys = [292, 512, 732]

const wells = []
for (let r = 0; r < 3; r += 1) {
  for (let c = 0; c < 3; c += 1) {
    const cx = xs[c]
    const cy = ys[r]
    // Active impulse beacon at top-right (r=0, c=2); anchor node at bottom-left (r=2, c=0)
    if (r === 0 && c === 2) continue
    const isDiagonal = (r === 1 && c === 1) || (r === 2 && c === 0)
    const radius = isDiagonal ? 64 : 52
    wells.push(
      `<circle cx="${cx}" cy="${cy}" r="${radius + 10}" fill="url(#wellShadow)" />` +
      `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${isDiagonal ? 'url(#ivoryNode)' : 'url(#slateNode)'}" />` +
      `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="url(#nodeRim)" stroke-width="2.5" />`
    )
  }
}

const masterSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1E2024"/>
      <stop offset="0.48" stop-color="#121417"/>
      <stop offset="1" stop-color="#090A0C"/>
    </linearGradient>
    <radialGradient id="ambient" cx="0.72" cy="0.28" r="0.55">
      <stop offset="0" stop-color="#E8BA57" stop-opacity="0.24"/>
      <stop offset="0.55" stop-color="#C89535" stop-opacity="0.06"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.26"/>
      <stop offset="0.35" stop-color="#FFFFFF" stop-opacity="0.07"/>
      <stop offset="1" stop-color="#FFFFFF" stop-opacity="0.02"/>
    </linearGradient>
    <radialGradient id="wellShadow" cx="0.5" cy="0.55" r="0.5">
      <stop offset="0" stop-color="#000000" stop-opacity="0.75"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="slateNode" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0" stop-color="#4A4F59"/>
      <stop offset="1" stop-color="#282B31"/>
    </linearGradient>
    <linearGradient id="ivoryNode" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0" stop-color="#FAF6EE"/>
      <stop offset="1" stop-color="#C9C1B2"/>
    </linearGradient>
    <linearGradient id="nodeRim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.38"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.25"/>
    </linearGradient>
    <linearGradient id="beacon" x1="0.18" y1="0" x2="0.82" y2="1">
      <stop offset="0" stop-color="#FFE69D"/>
      <stop offset="0.48" stop-color="#E7B34B"/>
      <stop offset="1" stop-color="#A8741B"/>
    </linearGradient>
    <linearGradient id="track" x1="292" y1="732" x2="732" y2="292" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#EAE4D8" stop-opacity="0.82"/>
      <stop offset="0.52" stop-color="#E5D1A2" stop-opacity="0.92"/>
      <stop offset="1" stop-color="#F2C764" stop-opacity="1"/>
    </linearGradient>
    <radialGradient id="beaconHalo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#F2C764" stop-opacity="0.52"/>
      <stop offset="0.6" stop-color="#D99B30" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#D99B30" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="beaconSheen" cx="0.34" cy="0.28" r="0.58">
      <stop offset="0" stop-color="#FFF5D4" stop-opacity="0.72"/>
      <stop offset="0.45" stop-color="#E7B34B" stop-opacity="0.12"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <filter id="beaconDrop" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#000000" flood-opacity="0.62"/>
    </filter>
  </defs>

  <!-- Outer machined obsidian tile -->
  <path d="${tile}" fill="url(#bg)"/>
  <path d="${tile}" fill="url(#ambient)"/>
  <path d="${tile}" fill="none" stroke="url(#rim)" stroke-width="3.5"/>

  <!-- Subtle precision bezel inset -->
  <rect x="132" y="132" width="760" height="760" rx="148" fill="none" stroke="#FFFFFF" stroke-opacity="0.06" stroke-width="2.5"/>

  <!-- Impulse diagonal conduit connecting bottom-left -> center -> live beacon -->
  <path d="M 292 732 L 732 292" fill="none" stroke="url(#track)" stroke-width="30" stroke-linecap="round"/>

  <!-- Recessed 3x3 precision nodes -->
  ${wells.join('\n  ')}

  <!-- Radiant active impulse beacon (top-right): brushed machined brass -->
  <circle cx="732" cy="292" r="168" fill="url(#beaconHalo)"/>
  <g filter="url(#beaconDrop)">
    <circle cx="732" cy="292" r="88" fill="url(#beacon)"/>
    <circle cx="732" cy="292" r="88" fill="url(#beaconSheen)"/>
    <circle cx="732" cy="292" r="88" fill="none" stroke="#FFF4CF" stroke-opacity="0.48" stroke-width="2.5"/>
    <circle cx="732" cy="292" r="62" fill="none" stroke="#3D2605" stroke-opacity="0.16" stroke-width="2"/>
    <circle cx="732" cy="292" r="22" fill="#FFF7DE" fill-opacity="0.92"/>
  </g>
</svg>
`

const smallSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect x="2" y="2" width="60" height="60" rx="15" fill="#121417" stroke="#363A42" stroke-width="2"/>
  <path d="M 18 46 L 46 18" stroke="#EAE4D8" stroke-width="6.5" stroke-linecap="round"/>
  <circle cx="18" cy="18" r="5" fill="#525864"/>
  <circle cx="32" cy="18" r="5" fill="#525864"/>
  <circle cx="18" cy="32" r="5" fill="#525864"/>
  <circle cx="46" cy="32" r="5" fill="#525864"/>
  <circle cx="32" cy="46" r="5" fill="#525864"/>
  <circle cx="46" cy="46" r="5" fill="#525864"/>
  <circle cx="18" cy="46" r="6" fill="#F0EAE0"/>
  <circle cx="32" cy="32" r="6" fill="#F0EAE0"/>
  <circle cx="46" cy="18" r="8.5" fill="#EBB94E"/>
</svg>
`

const traySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">
  <path d="M 8 24 L 24 8" stroke="#FFFFFF" stroke-width="3.6" stroke-linecap="round"/>
  <circle cx="8" cy="8" r="2.2" fill="#FFFFFF" opacity="0.55"/>
  <circle cx="16" cy="8" r="2.2" fill="#FFFFFF" opacity="0.55"/>
  <circle cx="8" cy="16" r="2.2" fill="#FFFFFF" opacity="0.55"/>
  <circle cx="24" cy="16" r="2.2" fill="#FFFFFF" opacity="0.55"/>
  <circle cx="16" cy="24" r="2.2" fill="#FFFFFF" opacity="0.55"/>
  <circle cx="24" cy="24" r="2.2" fill="#FFFFFF" opacity="0.55"/>
  <circle cx="8" cy="24" r="3.4" fill="#FFFFFF"/>
  <circle cx="16" cy="16" r="3.2" fill="#FFFFFF"/>
  <circle cx="24" cy="8" r="4.4" fill="#FFFFFF"/>
</svg>
`

writeFileSync(join(outDir, 'impulse-master.svg'), masterSvg)
writeFileSync(join(outDir, 'impulse-small.svg'), smallSvg)
writeFileSync(join(outDir, 'impulse-tray.svg'), traySvg)
console.log(`wrote impulse-master.svg, impulse-small.svg, impulse-tray.svg in ${outDir}`)
