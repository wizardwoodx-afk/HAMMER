/**
 * Vendors the HugeIcons set (MIT) locally for SelfImpulse.
 *
 * Run from the repo root:  node scripts/vendor-icons.mjs
 * Incremental re-fetch:    node scripts/vendor-icons.mjs --only search-02,add-01
 * Force re-download:       node scripts/vendor-icons.mjs --force
 *
 * What it does:
 *  1. Maps every Lucide glyph the app uses to a HugeIcons icon (table below).
 *  2. Verifies every mapped id exists on api.iconify.design (batched, loud failure).
 *  3. Downloads each SVG into src/renderer/src/selfimpulse/assets/icons/hugeicons/,
 *     stripping fixed width/height attributes (viewBox is kept). Downloads go
 *     through the batched JSON API (api.iconify.design/hugeicons.json?icons=...)
 *     because the per-icon /svg endpoint is heavily rate-limited; the file
 *     content is identical to what /hugeicons/<name>.svg serves.
 *  4. Writes LICENSE-NOTE.md from the Iconify collection metadata (aborts unless
 *     the license is an open one).
 *  5. Regenerates src/renderer/src/selfimpulse/components/HugeIcons.tsx with the
 *     geometry inlined as JSX, so nothing touches the DOM as raw HTML at runtime.
 *
 * Idempotent: existing SVGs are kept unless --force, and HugeIcons.tsx is
 * regenerated from the local files on every run.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ASSET_DIR = join(ROOT, 'src', 'renderer', 'src', 'selfimpulse', 'assets', 'icons', 'hugeicons')
const TSX_OUT = join(ROOT, 'src', 'renderer', 'src', 'selfimpulse', 'components', 'HugeIcons.tsx')
const COLLECTION = 'hugeicons'
const ICONIFY = 'https://api.iconify.design'
const VERIFY_BATCH = 100

const argv = process.argv.slice(2)
const onlyArg = argv.find((a) => a.startsWith('--only'))
const force = argv.includes('--force')
const ONLY = onlyArg
  ? onlyArg.split('=')[1].split(',').map((s) => s.trim()).filter(Boolean)
  : null

/**
 * Lucide glyph -> HugeIcons id (Iconify id without the `hugeicons:` prefix).
 * Keyed by the Lucide component name as `components/icons.tsx` used it, so the
 * rewrite stays diffable against the old import list. Several Lucide glyphs may
 * share one HugeIcons drawing when HugeIcons has no closer shape.
 */
const LUCIDE_TO_HUGE = {
  // Running state
  Activity: 'activity-03',
  LoaderCircle: 'loading-03',
  CircleDashed: 'loading-04',
  Pause: 'pause',
  Play: 'play',
  Power: 'power',
  CircleStop: 'stop-circle',
  Square: 'square-01',
  Timer: 'timer-02',
  Hourglass: 'hourglass',
  Clock: 'clock-01',
  History: 'history',
  RefreshCw: 'refresh',
  RotateCcw: 'rotate-ccw',
  Undo: 'undo',
  // Verdicts
  Check: 'tick-02',
  CheckCheck: 'tick-double-02',
  CircleCheck: 'circle-check',
  CircleX: 'cancel-circle',
  AlertOctagon: 'octagon-alert',
  AlertTriangle: 'alert-02',
  Info: 'information-circle',
  Ban: 'ban',
  X: 'cancel-01',
  // Creating, moving, connecting
  Plus: 'add-01',
  Copy: 'copy-01',
  Download: 'download-04',
  ArrowUp: 'arrow-up-02',
  Paperclip: 'attachment-01',
  Camera: 'camera-01',
  Scan: 'scan',
  Search: 'search-02',
  ExternalLink: 'external-link',
  Link: 'link-04',
  Plug: 'plug-01',
  Handshake: 'handshake',
  AtSign: 'at-sign',
  GitBranch: 'git-branch',
  GitCommit: 'git-commit',
  GitPullRequest: 'git-pull-request',
  Route: 'route-01',
  Signal: 'signal-full-01',
  Webhook: 'webhook',
  Command: 'command',
  Keyboard: 'keyboard',
  SlidersHorizontal: 'preference-horizontal',
  Settings: 'settings-02',
  Settings2: 'settings-02',
  Zap: 'flash',
  CircleHelp: 'circle-question-mark',
  // Where a thing lives
  File: 'file-01',
  Files: 'files-01',
  FilePlus: 'file-add',
  FileText: 'file-02',
  FileCode: 'file-code',
  FileCheck: 'file-check',
  FileUp: 'file-upload',
  FileOutput: 'file-export',
  Folder: 'folder-01',
  FolderPlus: 'folder-add',
  FolderOpen: 'folder-open',
  FolderSearch: 'folder-search',
  Archive: 'archive-02',
  Inbox: 'inbox',
  Library: 'library',
  Book: 'book-01',
  Notebook: 'notebook-01',
  Bookmark: 'bookmark-01',
  Scroll: 'scroll',
  Stamp: 'stamp',
  Table: 'table-01',
  List: 'list-view',
  ListChecks: 'task-01',
  Grid: 'layout-dashboard',
  Layers: 'layers-01',
  Package: 'package',
  Database: 'database-02',
  Server: 'server',
  Terminal: 'terminal',
  Monitor: 'monitor',
  Globe: 'globe-02',
  Presentation: 'presentation-01',
  Video: 'video-01',
  // Who and what the agent is
  User: 'user',
  Users: 'users',
  Brain: 'brain-01',
  BrainCircuit: 'brain-circuit',
  Cpu: 'cpu',
  MemoryStick: 'memory-stick',
  Toolbox: 'toolbox',
  FlaskConical: 'flask-conical',
  Gem: 'gem',
  Lightbulb: 'idea-01',
  Sparkles: 'sparkles',
  Palette: 'palette',
  Pen: 'pencil',
  Pin: 'pin',
  Gauge: 'gauge',
  Scale: 'scale',
  Eye: 'eye',
  EyeOff: 'eye-off',
  Key: 'key-02',
  Lock: 'lock',
  Shield: 'shield-01',
  ShieldOff: 'shield-off',
  ShieldAlert: 'shield-alert',
  ShieldX: 'shield-ban',
  BadgeCheck: 'badge-check',
  Moon: 'moon-02',
  Sun: 'sun-03',
  Eclipse: 'eclipse',
  Cloud: 'cloud',
  Diamond: 'diamond-01',
  Circle: 'circle',
  Radio: 'radio-01',
  Smile: 'smile',
  Ellipsis: 'more-horizontal',
  Minimize: 'minimize',
  PanelRightClose: 'panel-right-close',
  Calendar: 'calendar-03',
  Trash: 'delete-02',
  // Voice and text surfaces
  MessageSquare: 'message-01',
  Volume2: 'volume-high',
  VolumeX: 'volume-off',
  Mic: 'mic-01',
  MicOff: 'mic-off-01',
  AudioLines: 'audio-lines',
  Ear: 'ear',
  MessageCircle: 'message-circle',
  // Arrows
  ArrowLeft: 'arrow-left-02',
  ArrowRight: 'arrow-right-02',
  ArrowUpRight: 'arrow-up-right-01',
  ChevronDown: 'chevron-down',
  ChevronLeft: 'chevron-left',
  ChevronRight: 'chevron-right',
  ThumbsUp: 'thumbs-up',
  ThumbsDown: 'thumbs-down',
  // Channels and misc
  MessageSquareText: 'message-edit-01',
  Hash: 'hash',
  Send: 'sent',
  Phone: 'telephone',
  Network: 'hierarchy-square-01',
  Vault: 'vault',
  Wifi: 'wifi-01',
  WifiOff: 'wifi-disconnected-01',
  Flame: 'flame',
  Crown: 'crown',
  Building2: 'building-01',
  Code2: 'code',
  FolderGit2: 'folder-git-2',
  HardDrive: 'hard-drive',
  KeyRound: 'key-round',
  LockKeyhole: 'lock-keyhole',
  Loader2: 'loading-03',
  PanelLeft: 'panel-left',
  PanelRight: 'panel-right',
  Pencil: 'pencil',
  PenLine: 'pencil-line',
  Share2: 'share-01',
  ShieldCheck: 'shield-check',
  Minimize2: 'minimize-01',
  Maximize2: 'maximize-01',
  Table2: 'table-01',
  Trash2: 'delete-02',
  Undo2: 'undo-02',
  Aperture: 'aperture',
  Bot: 'bot',
  Boxes: 'boxes',
  CalendarClock: 'calendar-clock',
  CheckCircle2: 'circle-check',
  CircleUserRound: 'user-circle',
  Clipboard: 'clipboard',
  ClipboardPaste: 'clipboard-paste',
  FileImage: 'file-image',
  FileSpreadsheet: 'file-spreadsheet',
  Globe2: 'globe-02',
  HelpCircle: 'circle-question-mark',
  ImageOff: 'image-off',
  Laptop: 'laptop',
  Minus: 'minus-sign',
  MonitorUp: 'monitor-up',
  MoreHorizontal: 'more-horizontal',
  Paintbrush: 'paintbrush',
  PanelRightOpen: 'panel-right-open',
  Redo2: 'redo-02',
  RotateCw: 'rotate-cw',
  Scissors: 'scissors',
  ServerCog: 'server-cog',
  SwatchBook: 'swatch-book',
  TriangleAlert: 'alert-02',
  UserRound: 'user',
  Waypoints: 'hierarchy-square-02',
  CircleAlert: 'alert-circle',
  ArrowDown: 'arrow-down-02',
  ArrowDownLeft: 'arrow-down-left-01',
  ArrowRightLeft: 'arrow-data-transfer-horizontal',
  Bold: 'bold',
  BookMarked: 'bookmark-01',
  Braces: 'braces',
  Code: 'code',
  CornerDownLeft: 'corner-down-left',
  FileArchive: 'file-archive',
  FileCode2: 'file-code',
  FileDiff: 'file-diff',
  FileDown: 'file-download',
  FileKey: 'file-key',
  FileLock: 'file-lock',
  FilePlus2: 'file-add',
  FileSearch: 'file-search',
  Fingerprint: 'fingerprint-pattern',
  Grid3x3: 'layout-dashboard',
  GripVertical: 'drag-drop-vertical',
  Hand: 'hand',
  Heading1: 'heading-01',
  Heading2: 'heading-02',
  Image: 'image-01',
  Italic: 'italic',
  Link2: 'link-04',
  MessagesSquare: 'message-multiple-01',
  MousePointerClick: 'mouse-pointer-click',
  MoveRight: 'arrow-right-02',
  NotebookText: 'notebook-text',
  PanelBottom: 'panel-bottom',
  PanelBottomClose: 'panel-bottom-close',
  PanelLeftClose: 'panel-left-close',
  PanelLeftOpen: 'panel-left-open',
  PencilLine: 'pencil-line',
  QrCode: 'qr-code',
  Save: 'floppy-disk',
  ScanEye: 'scan-eye',
  ScanSearch: 'scan-search',
  ScrollText: 'scroll-text',
  SendHorizontal: 'sent',
  Slash: 'slash',
  SquarePen: 'edit-02',
  SquareTerminal: 'square-terminal',
  TextQuote: 'text-quote',
  ToggleLeft: 'toggle-left',
  Type: 'text',
  Upload: 'upload-04',
  UserPlus: 'user-plus',
  Wallet: 'wallet-01',
  Workflow: 'workflow-square-01',
  Wrench: 'wrench-01',
  ChevronsUpDown: 'unfold-more',
  ChevronUp: 'chevron-up',
  CircleDollarSign: 'circle-dollar-sign',
  // Lucide ships `*Icon`-suffixed aliases for some glyphs; the app re-exports
  // them, so they ride the same drawings.
  CheckIcon: 'tick-02',
  ChevronDownIcon: 'chevron-down',
  ChevronLeftIcon: 'chevron-left',
  ChevronRightIcon: 'chevron-right',
  ChevronUpIcon: 'chevron-up',
  CircleIcon: 'circle',
  GripVerticalIcon: 'drag-drop-vertical',
  MinusIcon: 'minus-sign',
  MoreHorizontalIcon: 'more-horizontal',
  PanelLeftIcon: 'panel-left',
  SearchIcon: 'search-02',
  XIcon: 'cancel-01',
  PinOff: 'pin-off'
}

/** Licenses the project is willing to ship vendor art under. */
const OPEN_LICENSES = new Set([
  'MIT',
  'CC0-1.0',
  'Apache-2.0',
  'ISC',
  'Unlicense',
  'CC-BY-4.0',
  'CC-BY-3.0',
  'CC-BY-SA-4.0'
])

/** Honor a 429's Retry-After before giving up entirely. */
async function fetchJson(url, retries = 3) {
  let lastError
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url)
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after') ?? '60')
        console.warn(`  rate limited (429); sleeping ${retryAfter}s (attempt ${attempt}/${retries})`)
        await new Promise((resolve) => setTimeout(resolve, (retryAfter + 1) * 1000))
        continue
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
      return await res.json()
    } catch (error) {
      lastError = error
      console.warn(`  fetch attempt ${attempt}/${retries} failed: ${error.message}`)
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    }
  }
  throw lastError
}

/** PascalCase component name for a HugeIcons id (`search-02` -> `Search02`). */
function componentName(id) {
  const name = id
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
  if (!/^[A-Za-z]/.test(name)) throw new Error(`Cannot name a component for id "${id}"`)
  return name
}

/**
 * Verify every id and download it, via the batched JSON API: one request per
 * VERIFY_BATCH icons returns both the found bodies and a `not_found` list.
 * Returns a report of written/kept counts.
 */
async function verifyAndDownload(ids) {
  const notFound = []
  let written = 0
  let kept = 0
  for (let i = 0; i < ids.length; i += VERIFY_BATCH) {
    const chunk = ids.slice(i, i + VERIFY_BATCH)
    const data = await fetchJson(`${ICONIFY}/${COLLECTION}.json?icons=${encodeURIComponent(chunk.join(','))}`)
    for (const missing of data.not_found ?? []) notFound.push(missing)

    for (const id of chunk) {
      const file = join(ASSET_DIR, `${id}.svg`)
      if (!force && existsSync(file)) {
        kept++
        continue
      }
      const entry = data.icons?.[id] ?? data.aliases?.[id]
      if (!entry) throw new Error(`iconify returned no body for "${id}"`)
      const body = data.icons?.[id]?.body ?? data.aliases?.[id]?.body
      if (!body) throw new Error(`iconify returned no drawable body for "${id}"`)
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`
      writeFileSync(file, normalizeSvg(svg))
      written++
    }
    if (i + VERIFY_BATCH < ids.length) {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  if (notFound.length > 0) {
    console.error(`\nFAILED: ${notFound.length} mapped icon(s) do not exist in ${COLLECTION}:`)
    for (const id of notFound) console.error(`  - ${id}`)
    console.error('Fix the mapping table in scripts/vendor-icons.mjs (or pick a fallback via the')
    console.error('Iconify search API: ' + ICONIFY + '/search?query=<word>&limit=64) and re-run.')
    process.exit(1)
  }
  console.log(`Verified all ${ids.length} ids exist in ${COLLECTION}; SVGs: ${written} written, ${kept} kept (idempotent).`)
}

/** Strip fixed width/height so the svg scales via viewBox; keep everything else. */
function normalizeSvg(svg) {
  const out = svg
    .replace(/\s(width|height)="[^"]*"/g, '')
    .replace(/\s(width|height)='[^']*'/g, '')
    .trim() + '\n'
  if (!/viewBox="0 0 24 24"/.test(out)) {
    throw new Error('downloaded svg is missing the 24x24 viewBox')
  }
  // HugeIcons is a stroke set served with currentColor; harden the invariant.
  if (!/stroke="currentColor"/.test(out)) {
    throw new Error('downloaded svg does not draw with currentColor')
  }
  return out
}

/** Convert a SVG fragment into JSX. Flat glyphs in, camel-cased attributes out. */
function svgInnerToJsx(inner) {
  const tagRe = /<(\/?)([a-zA-Z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))*)\s*(\/?)>|<!(--)?\[?[^\n]*?>/g
  const attrRe = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
  let out = ''
  let lastIndex = 0
  const stack = []
  let match
  while ((match = tagRe.exec(inner)) !== null) {
    const between = inner.slice(lastIndex, match.index).trim()
    if (between) out += between
    lastIndex = tagRe.lastIndex
    const [, closing, rawTag, rawAttrs = '', selfClose] = match
    if (closing) {
      const openTag = stack.pop()
      if (openTag !== rawTag) throw new Error(`unbalanced tags: </${rawTag}> closes <${openTag ?? 'nothing'}>`)
      out += `</${rawTag}>`
      continue
    }
    if (rawTag.startsWith('!')) continue // comments / declarations
    let attrs = ''
    let attrMatch
    while ((attrMatch = attrRe.exec(rawAttrs)) !== null) {
      const rawName = attrMatch[1]
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? ''
      if (rawName === 'xmlns') continue
      // The IconFrame owns the set-level presentation attributes (fill defaults
      // to none so the stateful fill swap reaches every path); strip only the
      // uniform defaults, keep any per-element deviation.
      if (
        (rawName === 'fill' && value === 'none') ||
        (rawName === 'stroke' && value === 'currentColor') ||
        (rawName === 'stroke-width' && value === '1.5') ||
        (rawName === 'stroke-linecap' && value === 'round') ||
        (rawName === 'stroke-linejoin' && value === 'round')
      ) {
        continue
      }
      const name = /^(data|aria)-/.test(rawName)
        ? rawName
        : rawName.replace(/:([a-z])/g, (_, c) => c.toUpperCase()).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      attrs += ` ${name}="${value}"`
    }
    if (selfClose || /^(path|circle|ellipse|line|polyline|polygon|rect|use|stop)$/.test(rawTag)) {
      out += `<${rawTag}${attrs} />`
    } else {
      stack.push(rawTag)
      out += `<${rawTag}${attrs}>`
    }
  }
  const trailing = inner.slice(lastIndex).trim()
  if (trailing) out += trailing
  if (stack.length > 0) throw new Error(`unclosed tags in svg fragment: ${stack.join(', ')}`)
  return out
}

function extractInner(svg) {
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
  if (!inner) throw new Error('svg body is empty')
  return svgInnerToJsx(inner)
}

async function writeLicenseNote(iconCount) {
  const data = await fetchJson(`${ICONIFY}/collections?prefixes=${COLLECTION}`)
  const info = data[COLLECTION]
  if (!info) throw new Error('Iconify returned no metadata for ' + COLLECTION)
  const license = info.license ?? {}
  const spdx = license.spdx ?? license.title ?? 'unknown'
  if (!OPEN_LICENSES.has(spdx)) {
    console.error(`\nSTOPPED: the ${COLLECTION} collection license (${spdx}) is not an open license this`)
    console.error('project ships under. Nothing was vendored. License metadata:')
    console.error(JSON.stringify(license, null, 2))
    process.exit(2)
  }
  const date = new Date().toISOString().slice(0, 10)
  const note = [
    '# Vendored icons: HugeIcons',
    '',
    `Source: [Huge Icons on Iconify](${info.author?.url ?? 'https://icon-sets.iconify.design/hugeicons/'}) ` +
      `(${ICONIFY}/collections?prefixes=hugeicons), fetched on ${date}.`,
    '',
    `License: ${license.title ?? spdx} (SPDX: ${spdx}). ${
      info.author?.name ? `Author: ${info.author.name}. ` : ''
    }The ${iconCount} SVG files beside this note were downloaded from api.iconify.design and are`,
    'redistributed under that license. Icons are stroke-based 24x24 drawings rendered with',
    'stroke="currentColor"; no runtime network fetch happens anywhere in the app.',
    ''
  ].join('\n')
  writeFileSync(join(ASSET_DIR, 'LICENSE-NOTE.md'), note)
  return { title: license.title ?? spdx, spdx, date }
}

async function main() {
  mkdirSync(ASSET_DIR, { recursive: true })

  const targets = [...new Set(Object.values(LUCIDE_TO_HUGE))].sort()
  const wanted = ONLY ? targets.filter((id) => ONLY.includes(id)) : targets
  if (ONLY) {
    const unknown = ONLY.filter((id) => !targets.includes(id))
    if (unknown.length > 0) {
      console.error(`--only names not in the mapping table: ${unknown.join(', ')}`)
      process.exit(1)
    }
  }

  console.log(`Vendoring ${wanted.length} of ${targets.length} mapped ${COLLECTION} icons...`)
  await verifyAndDownload(wanted)

  const license = await writeLicenseNote(targets.length)
  console.log(`License: ${license.title} (${license.spdx}) recorded in LICENSE-NOTE.md.`)

  // Regenerate HugeIcons.tsx from the local SVGs (all of them, even under --only,
  // so the module always matches the full asset directory).
  const localIds = targets.filter((id) => existsSync(join(ASSET_DIR, `${id}.svg`)))
  if (localIds.length !== targets.length) {
    throw new Error(`${targets.length - localIds.length} mapped SVGs are missing from ${ASSET_DIR}; re-run without --only`)
  }

  const geometry = localIds.map((id) => {
    const jsx = extractInner(readFileSync(join(ASSET_DIR, `${id}.svg`), 'utf8'))
    return `  '${id}': (\n    <>\n${jsx}\n    </>\n  )`
  })

  const components = localIds.map((id) => {
    const name = componentName(id)
    return [
      `/** HugeIcons "${id}". */`,
      `export function ${name}(props: HugeIconProps) {`,
      `  return <IconFrame {...props} name="${id}" />`,
      `}`,
      ''
    ].join('\n')
  })

  const tsx = `/**
 * GENERATED FILE — do not edit by hand.
 * Regenerated by \`node scripts/vendor-icons.mjs\` from
 * src/renderer/src/selfimpulse/assets/icons/hugeicons/*.svg
 * (HugeIcons, ${license.title} — see assets/icons/hugeicons/LICENSE-NOTE.md).
 *
 * Every glyph is a stroke drawing on a 24-unit grid. Geometry is inlined as JSX
 * (never injected as raw HTML), the stroke tracks currentColor, and the stroke
 * width is compensated for the rendered pixel size so one optical weight holds
 * across the family.
 */

import type { ReactNode, SVGProps } from 'react'

export type HugeIconProps = {
  size?: number
  strokeWidth?: number
  fill?: string
  className?: string
} & Omit<SVGProps<SVGSVGElement>, 'viewBox' | 'width' | 'height' | 'fill'>

export type HugeIconComponent = (props: HugeIconProps) => ReactNode

const OPTICAL_STROKE_PX = 1.35

/** The thickness every glyph lands on screen, whatever size it is set at. */
function defaultStrokeWidth(size: number): number {
  return Math.round(((OPTICAL_STROKE_PX * 24) / size) * 100) / 100
}

const GEOMETRY: Record<string, ReactNode> = {
${geometry.join(',\n')}
}

/** Renders one vendored glyph by id; an unknown id draws the neutral marker. */
export function IconFrame({
  name,
  size = 24,
  strokeWidth,
  fill,
  ...rest
}: HugeIconProps & { name: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={fill ?? 'none'}
      stroke="currentColor"
      strokeWidth={strokeWidth ?? defaultStrokeWidth(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {GEOMETRY[name] ?? <circle cx="12" cy="12" r="8" />}
    </svg>
  )
}

${components.join('\n')}
`
  writeFileSync(TSX_OUT, tsx)
  console.log(`Regenerated ${TSX_OUT} with ${localIds.length} glyphs.`)
}

main().catch((error) => {
  console.error('\nvendor-icons failed:', error.message)
  process.exit(1)
})
