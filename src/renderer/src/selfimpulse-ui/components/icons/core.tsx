import { forwardRef } from 'react'
import { cn } from '../../lib/cn'

/**
 * SelfImpulse — icon engine.
 *
 * Every glyph in the console is drawn by this file (or one of its
 * sibling groups) on a 24-unit grid with a 1.75 stroke, round joins
 * and `currentColor` — so an icon inherits ink exactly like text and
 * re-skins with every theme. Components never embed raw `<svg>`; they
 * compose these. The engine is small; the craft is in the paths,
 * which are hand-tuned once and then never touched again.
 */

export interface IconProps extends Omit<React.SVGProps<SVGSVGElement>, 'children' | 'name'> {
  /** Pixel edge length (square). Default 16 — the console body size. */
  size?: number
  /** Stroke override. Default: the glyph's authored weight. */
  strokeWidth?: number
}

export type IconComponent = React.ForwardRefExoticComponent<IconProps & React.RefAttributes<SVGSVGElement>>

interface GlyphSpec {
  /** One or more stroke paths on the 24-grid. */
  d?: readonly string[]
  /** Circles rendered as strokes. */
  circles?: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly r: number }>
  /** Filled shapes (the status-dot family). */
  fill?: readonly string[]
  /** Authored stroke weight. Default 1.75. */
  weight?: number
}

export function makeIcon(displayName: string, spec: GlyphSpec): IconComponent {
  const weight = spec.weight ?? 1.75
  const Component = forwardRef<SVGSVGElement, IconProps>(function Icon(
    { size = 16, strokeWidth, className, ...rest },
    ref
  ) {
    return (
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth ?? weight}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        data-si-icon={displayName}
        className={cn('shrink-0 select-none', className)}
        {...rest}
      >
        {spec.fill?.map((d) => (
          <path key={`f-${d}`} d={d} fill="currentColor" stroke="none" />
        ))}
        {spec.circles?.map((c) => (
          <circle key={`c-${c.cx}-${c.cy}`} cx={c.cx} cy={c.cy} r={c.r} />
        ))}
        {spec.d?.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    )
  })
  Component.displayName = `Si${displayName}Icon`
  return Component
}

/* ---------------------------------------------------------- chevrons ------ */

export const ChevronDownIcon = makeIcon('ChevronDown', { d: ['m6 9 6 6 6-6'] })
export const ChevronUpIcon = makeIcon('ChevronUp', { d: ['m18 15-6-6-6 6'] })
export const ChevronRightIcon = makeIcon('ChevronRight', { d: ['m9 18 6-6-6-6'] })
export const ChevronLeftIcon = makeIcon('ChevronLeft', { d: ['m15 18-6-6 6-6'] })
export const ChevronsUpDownIcon = makeIcon('ChevronsUpDown', { d: ['m7 15 5 5 5-5', 'm7 9 5-5 5 5'] })
export const CaretDownIcon = makeIcon('CaretDown', { d: ['m6 9 6 6 6-6'], weight: 2.25 })
export const CaretRightIcon = makeIcon('CaretRight', { d: ['m9 18 6-6-6-6'], weight: 2.25 })

/* ------------------------------------------------------------- marks ------ */

export const CheckIcon = makeIcon('Check', { d: ['M20 6 9 17l-5-5'], weight: 2 })
export const XIcon = makeIcon('X', { d: ['M18 6 6 18', 'm6 6 12 12'], weight: 2 })
export const PlusIcon = makeIcon('Plus', { d: ['M5 12h14', 'M12 5v14'] })
export const MinusIcon = makeIcon('Minus', { d: ['M5 12h14'] })
export const DotIcon = makeIcon('Dot', { fill: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'] })
export const StarIcon = makeIcon('Star', {
  d: [
    'M12 2.5 14.62 8.1l6.13.72-4.52 4.2 1.15 6.05L12 16.32l-5.38 2.75 1.15-6.05-4.52-4.2 6.13-.72Z'
  ]
})
export const HeartIcon = makeIcon('Heart', {
  d: [
    'M19.4 5.6a5 5 0 0 0-7.07 0L12 5.93l-.33-.33a5 5 0 1 0-7.07 7.07l7.05 7.05a.5.5 0 0 0 .7 0l7.05-7.05a5 5 0 0 0 0-7.07Z'
  ]
})
export const BookmarkIcon = makeIcon('Bookmark', {
  d: ['m19 21-7-4.5L5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1Z']
})
export const FlagIcon = makeIcon('Flag', {
  d: ['M4 22V3', 'M4 4h13.5a.5.5 0 0 1 .4.8L15 9l2.9 4.2a.5.5 0 0 1-.4.8H4']
})
export const PinIcon = makeIcon('Pin', {
  d: ['M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z'],
  circles: [{ cx: 12, cy: 10, r: 2.5 }]
})

/* ------------------------------------------------------------ status ------ */

export const CircleAlertIcon = makeIcon('CircleAlert', {
  d: ['M12 8v4', 'M12 16h.01'],
  circles: [{ cx: 12, cy: 12, r: 10 }]
})
export const TriangleAlertIcon = makeIcon('TriangleAlert', {
  d: [
    'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z',
    'M12 9v4',
    'M12 17h.01'
  ]
})
export const CircleCheckIcon = makeIcon('CircleCheck', {
  d: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'm9 11 3 3L22 4']
})
export const CircleXIcon = makeIcon('CircleX', {
  d: ['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z', 'm15 9-6 6', 'm9 9 6 6']
})
export const InfoIcon = makeIcon('Info', {
  d: ['M12 16v-4', 'M12 8h.01'],
  circles: [{ cx: 12, cy: 12, r: 10 }]
})
export const CircleDashedIcon = makeIcon('CircleDashed', {
  d: ['M8.6 2.7c1.1-.4 2.2-.7 3.4-.7a10 10 0 1 1-9.3 13.6'],
  weight: 1.5
})
export const ClockIcon = makeIcon('Clock', {
  d: ['M12 6v6l4 2'],
  circles: [{ cx: 12, cy: 12, r: 10 }]
})
export const ShieldIcon = makeIcon('Shield', { d: ['M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10Z'] })
export const LifeBuoyIcon = makeIcon('LifeBuoy', {
  d: [
    'm4.9 4.9 4.2 4.2',
    'm14.9 14.9 4.2 4.2',
    'm14.9 9.1 4.2-4.2',
    'm4.9 19.1 4.2-4.2',
    'm14.5 9.5 5 5',
    'm9.5 14.5-5 5'
  ],
  circles: [
    { cx: 12, cy: 12, r: 10 },
    { cx: 12, cy: 12, r: 4 }
  ]
})

/* ------------------------------------------------------------- arrows ----- */

export const ArrowUpIcon = makeIcon('ArrowUp', { d: ['M12 19V5', 'm5 12 7-7 7 7'] })
export const ArrowDownIcon = makeIcon('ArrowDown', { d: ['M12 5v14', 'm19 12-7 7-7-7'] })
export const ArrowRightIcon = makeIcon('ArrowRight', { d: ['M5 12h14', 'm12 5 7 7-7 7'] })
export const ArrowLeftIcon = makeIcon('ArrowLeft', { d: ['M19 12H5', 'm12 19-7-7 7-7'] })
export const ArrowUpRightIcon = makeIcon('ArrowUpRight', { d: ['M7 17 17 7', 'M8 7h9v9'] })
export const CornerDownLeftIcon = makeIcon('CornerDownLeft', {
  d: ['M20 4v7a4 4 0 0 1-4 4H4', 'm9 10-5 5 5 5']
})
export const CornerDownRightIcon = makeIcon('CornerDownRight', {
  d: ['m10 10 5 5-5 5', 'M20 4v7a4 4 0 0 1-4 4H4']
})
export const RefreshIcon = makeIcon('Refresh', {
  d: ['M21 12a9 9 0 1 1-2.64-6.36L21 8', 'M21 3v5h-5']
})
export const UndoIcon = makeIcon('Undo', { d: ['M3 7v6h6', 'M21 17a9 9 0 0 0-15-6.7L3 13'] })
export const RedoIcon = makeIcon('Redo', { d: ['M21 7v6h-6', 'M3 17a9 9 0 0 1 15-6.7L21 13'] })
export const RepeatIcon = makeIcon('Repeat', {
  d: ['m17 2 4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'm7 22-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3']
})
export const ExpandIcon = makeIcon('Expand', {
  d: ['m21 21-6-6', 'M21 21v-4.5', 'M21 21h-4.5', 'M3 3l6 6', 'M3 3v4.5', 'M3 3h4.5']
})

/* -------------------------------------------------------------- files ----- */

export const FileIcon = makeIcon('File', {
  d: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4']
})
export const FileTextIcon = makeIcon('FileText', {
  d: [
    'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z',
    'M14 2v4a2 2 0 0 0 2 2h4',
    'M16 13H8',
    'M16 17H8',
    'M10 9H8'
  ]
})
export const ImageIcon = makeIcon('Image', {
  d: [
    'm21 15-4.35-4.35a1.5 1.5 0 0 0-2.12 0L4 21',
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z'
  ],
  circles: [{ cx: 9, cy: 9, r: 2 }]
})
export const CodeIcon = makeIcon('Code', { d: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'] })
export const FileJsonIcon = makeIcon('FileJson', {
  d: [
    'M10 12.5H8a1.5 1.5 0 0 0-1.5 1.5v4A1.5 1.5 0 0 1 5 19.5a1.5 1.5 0 0 1 1.5 1.5',
    'M16 12.5h-2',
    'M15 2H6a2 2 0 0 0-2 2v4',
    'M18 22a2 2 0 0 0 2-2v-4c0-1 .5-1.6 1.4-2.4L18.4 8.6c-.8.9-1.4 1.4-2.4 1.4h-1.4'
  ]
})
export const FileCodeIcon = makeIcon('FileCode', {
  d: [
    'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z',
    'M14 2v4a2 2 0 0 0 2 2h4',
    'm10 12-2 2 2 2',
    'm14 12 2 2-2 2'
  ]
})
export const DatabaseIcon = makeIcon('Database', {
  d: [
    'M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3Z',
    'M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5',
    'M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3'
  ]
})
export const FolderIcon = makeIcon('Folder', {
  d: ['M4 20h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7.5L10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Z']
})
export const ArchiveIcon = makeIcon('Archive', {
  d: ['M2 3h20v5H2z', 'M4 8v12a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V8', 'M10 12h4']
})
export const PaperclipIcon = makeIcon('Paperclip', {
  d: [
    'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48'
  ]
})
export const DownloadIcon = makeIcon('Download', {
  d: ['M12 15V3', 'm7 10 5 5 5-5', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4']
})
export const UploadIcon = makeIcon('Upload', {
  d: ['M12 3v12', 'm7 8 5-5 5 5', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4']
})
export const SendIcon = makeIcon('Send', {
  d: [
    'M14.54 21.7a.5.5 0 0 0 .93-.03l6.5-19a.5.5 0 0 0-.63-.64l-19 6.5a.5.5 0 0 0-.03.94l7.9 3.18a1 1 0 0 1 .55.55z',
    'm21.85 2.15-10.94 10.94'
  ]
})

/* ----------------------------------------------------------- interface ---- */

export const SearchIcon = makeIcon('Search', {
  d: ['m21 21-4.35-4.35'],
  circles: [{ cx: 11, cy: 11, r: 8 }]
})
export const CommandIcon = makeIcon('Command', {
  d: [
    'M18 3a3 3 0 0 0-3 3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0 3-3Z'
  ]
})
export const SettingsIcon = makeIcon('Settings', {
  d: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z'
  ],
  circles: [{ cx: 12, cy: 12, r: 3 }]
})
export const SlidersIcon = makeIcon('Sliders', {
  d: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6']
})
export const FilterIcon = makeIcon('Filter', { d: ['M22 3H2l8 9.46V19l4 2v-8.54Z'] })
export const MoreHorizontalIcon = makeIcon('MoreHorizontal', {
  d: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  weight: 2.5
})
export const MoreVerticalIcon = makeIcon('MoreVertical', {
  d: ['M12 5h.01', 'M12 12h.01', 'M12 19h.01'],
  weight: 2.5
})
export const EyeIcon = makeIcon('Eye', {
  d: [
    'M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0'
  ],
  circles: [{ cx: 12, cy: 12, r: 3 }]
})
export const EyeOffIcon = makeIcon('EyeOff', {
  d: [
    'M10.73 5.08A10.4 10.4 0 0 1 12 5c7 0 10 7 10 7a17 17 0 0 1-2.16 3.19',
    'M6.61 6.61A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.39-1.61',
    'M2 2l20 20',
    'M9.9 9.9a3 3 0 0 0 4.2 4.2'
  ]
})
export const LockIcon = makeIcon('Lock', {
  d: ['M7 11V7a5 5 0 0 1 10 0v4', 'M5 11h14v10H5z']
})
export const UnlockIcon = makeIcon('Unlock', {
  d: ['M7 11V7a5 5 0 0 1 9.9-1', 'M5 11h14v10H5z']
})
export const GlobeIcon = makeIcon('Globe', {
  d: [
    'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z',
    'M2 12h20',
    'M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10Z'
  ]
})
export const KeyboardIcon = makeIcon('Keyboard', {
  d: [
    'M10 8h.01',
    'M12 12h.01',
    'M14 8h.01',
    'M16 12h.01',
    'M18 8h.01',
    'M6 12h.01',
    'M8 16h.01',
    'M16 16h.01',
    'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z'
  ]
})
export const KeyboardOffIcon = makeIcon('KeyboardOff', {
  d: [
    'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Z',
    'M6 8h.01',
    'M10 8h.01',
    'M14 8h.01',
    'M18 8h.01',
    'M8 12h.01',
    'M12 12h.01',
    'M16 12h.01',
    'M7 16h10',
    'm2 2 20 20'
  ]
})
export const MousePointerIcon = makeIcon('MousePointer', {
  d: ['m3 3 7.07 17 2.51-7.39L20 10.09z', 'm13 13 6 6']
})
export const CursorTextIcon = makeIcon('CursorText', {
  d: [
    'M17 22v-2a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4V2',
    'M7 22v-2a4 4 0 0 0 4-4V8a4 4 0 0 0-4-4V2',
    'M7 12h10'
  ]
})
export const HandIcon = makeIcon('Hand', {
  d: [
    'M18 11V6a2 2 0 0 0-4 0v5',
    'M14 10V4a2 2 0 0 0-4 0v2',
    'M10 10.5V6a2 2 0 0 0-4 0v8',
    'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'
  ]
})
export const GrabIcon = makeIcon('Grab', {
  d: [
    'M18 11.5V9a2 2 0 0 0-4 0',
    'M14 10V8a2 2 0 0 0-4 0v2',
    'M10 9.5V8a2 2 0 0 0-4 0v8',
    'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'
  ]
})
export const MaximizeIcon = makeIcon('Maximize', {
  d: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3']
})
export const MinimizeIcon = makeIcon('Minimize', {
  d: ['M8 3v3a2 2 0 0 1-2 2H3', 'M21 8h-3a2 2 0 0 1-2-2V3', 'M3 16h3a2 2 0 0 1 2 2v3', 'M16 21v-3a2 2 0 0 1 2-2h3']
})

/* --------------------------------------------------------------- media ---- */

export const PlayIcon = makeIcon('Play', { d: ['m6 3 14 9-14 9V3Z'], weight: 2 })
export const PauseIcon = makeIcon('Pause', { d: ['M6 4h3v16H6z', 'M15 4h3v16h-3z'] })
export const StopIcon = makeIcon('Stop', { d: ['M6 6h12v12H6z'], weight: 2 })
export const SkipForwardIcon = makeIcon('SkipForward', { d: ['m5 4 10 8-10 8V4Z', 'M19 5v14'] })
export const SkipBackIcon = makeIcon('SkipBack', { d: ['m19 4-10 8 10 8V4Z', 'M5 5v14'] })
export const VolumeIcon = makeIcon('Volume', {
  d: [
    'M11 4.7a.7.7 0 0 0-1.2-.44L6.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h3.4l3.4 3.74A.7.7 0 0 0 11 19.3Z',
    'M16 9a5 5 0 0 1 0 6'
  ]
})
export const VolumeOffIcon = makeIcon('VolumeOff', {
  d: [
    'M11 4.7a.7.7 0 0 0-1.2-.44L6.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h3.4l3.4 3.74A.7.7 0 0 0 11 19.3Z',
    'm22 9-6 6',
    'm16 9 6 6'
  ]
})
export const MicIcon = makeIcon('Mic', {
  d: ['M12 2a3 3 0 0 1 3 3v6a3 3 0 1 1-6 0V5a3 3 0 0 1 3-3Z', 'M19 10v1a7 7 0 0 1-14 0v-1', 'M12 18v4']
})
export const MicOffIcon = makeIcon('MicOff', {
  d: [
    'M2 2l20 20',
    'M18.89 13.32A7 7 0 0 0 19 10',
    'M5 10v1a7 7 0 0 0 12 4.9',
    'M15 9.34V5a3 3 0 0 0-5.68-1.33',
    'M9 9v2a3 3 0 0 0 5.14 2.1',
    'M12 18v4'
  ]
})
export const HeadphonesIcon = makeIcon('Headphones', {
  d: [
    'M3 18v-6a9 9 0 0 1 18 0v6',
    'M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3v5Z',
    'M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3v5Z'
  ]
})
export const ScreenShareIcon = makeIcon('ScreenShare', {
  d: ['M2 3h20v14H2z', 'M8 21h8', 'M12 17v4', 'm9 10 3-3 3 3', 'M12 13V7']
})
export const VideoIcon = makeIcon('Video', {
  d: ['m22 8-6 4 6 4V8Z', 'M14 6H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2Z']
})
export const VideoOffIcon = makeIcon('VideoOff', {
  d: [
    'M10.66 6H14a2 2 0 0 1 2 2v2.34l1 1V8a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2v8l-9.1-9.1',
    'M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1.9l1.5 1.5',
    'M2 2l20 20'
  ]
})
export const CameraIcon = makeIcon('Camera', {
  d: ['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z'],
  circles: [{ cx: 12, cy: 13, r: 3 }]
})
export const WandIcon = makeIcon('Wand', {
  d: [
    'm3 21 11.5-11.5',
    'M15 4l1-2 1 2 2 1-2 1-1 2-1-2-2-1 2-1Z',
    'M5 3l.7 1.4L7 5l-1.3.6L5 7l-.7-1.4L3 5l1.3-.6L5 3Z',
    'M19 13l.7 1.4L21 15l-1.3.6L19 17l-.7-1.4L17 15l1.3-.6L19 13Z'
  ]
})
export const SparklesIcon = makeIcon('Sparkles', {
  d: [
    'M9.94 15.5a2 2 0 0 0-1.44-1.44L2.37 12.5a.5.5 0 0 1 0-.96l6.13-1.56A2 2 0 0 0 9.94 8.54l1.56-6.13a.5.5 0 0 1 .96 0l1.56 6.13a2 2 0 0 0 1.44 1.44l6.13 1.56a.5.5 0 0 1 0 .96l-6.13 1.56a2 2 0 0 0-1.44 1.44l-1.56 6.13a.5.5 0 0 1-.96 0z',
    'M20 3v4',
    'M22 5h-4',
    'M4 17v2',
    'M5 18H3'
  ]
})
export const ZapIcon = makeIcon('Zap', {
  d: [
    'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14Z'
  ]
})

/* -------------------------------------------------------- navigation ----- */

export const HomeIcon = makeIcon('Home', {
  d: ['m3 9.5 9-7.5 9 7.5', 'M5 8.5V21h14V8.5', 'M9.5 21v-6h5v6']
})
export const PanelLeftIcon = makeIcon('PanelLeft', { d: ['M3 3h18v18H3z', 'M9 3v18'] })
export const PanelRightIcon = makeIcon('PanelRight', { d: ['M3 3h18v18H3z', 'M15 3v18'] })
export const LayoutIcon = makeIcon('Layout', { d: ['M3 3h18v18H3z', 'M3 9h18', 'M9 9v12'] })
export const GridIcon = makeIcon('Grid', {
  d: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M14 14h7v7h-7z', 'M3 14h7v7H3z']
})
export const ListIcon = makeIcon('List', {
  d: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01']
})
export const RowsIcon = makeIcon('Rows', { d: ['M3 5h18v5H3z', 'M3 14h18v5H3z'] })
export const ColumnsIcon = makeIcon('Columns', { d: ['M5 3h5v18H5z', 'M14 3h5v18h-5z'] })
export const LayersIcon = makeIcon('Layers', {
  d: ['m12 2 9 4.5-9 4.5-9-4.5L12 2Z', 'm3 12 9 4.5 9-4.5', 'm3 17 9 4.5 9-4.5']
})
export const CompassIcon = makeIcon('Compass', {
  d: ['M16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88Z'],
  circles: [{ cx: 12, cy: 12, r: 10 }]
})
export const MapIcon = makeIcon('Map', {
  d: ['m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z', 'M9 3v15', 'M15 6v15']
})
export const RouteIcon = makeIcon('Route', {
  d: ['M6 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M18 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M13 8h-3a2 2 0 0 0-2 2v3c0 .5-.2 1-.5 1.4'],
  weight: 1.5
})
export const AnchorIcon = makeIcon('Anchor', {
  d: ['M12 22V8', 'M5 12H2a10 10 0 0 0 20 0h-3'],
  circles: [{ cx: 12, cy: 5, r: 3 }]
})
export const BellIcon = makeIcon('Bell', {
  d: [
    'M10.27 21a2 2 0 0 0 3.46 0',
    'M3.26 15.33A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.67C19.41 13.96 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33Z'
  ]
})
export const BellOffIcon = makeIcon('BellOff', {
  d: [
    'M10.27 21a2 2 0 0 0 3.46 0',
    'M18.63 13A17.9 17.9 0 0 1 18 8',
    'M6.26 6.22A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33A1 1 0 0 0 4 17h13',
    'M2 2l20 20'
  ]
})
export const InboxIcon = makeIcon('Inbox', {
  d: [
    'M22 12h-6l-2 3h-4l-2-3H2',
    'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z'
  ]
})
export const CalendarIcon = makeIcon('Calendar', {
  d: ['M16 2v4', 'M8 2v4', 'M3 10h18', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z']
})
export const CalendarCheckIcon = makeIcon('CalendarCheck', {
  d: [
    'M16 2v4',
    'M8 2v4',
    'M3 10h18',
    'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
    'm9 14 2 2 4-4'
  ]
})
export const HistoryIcon = makeIcon('History', {
  d: ['M3 12a9 9 0 1 0 9-9 9 9 0 0 0-7.6 4.2', 'M3 3v5h5', 'M12 7v5l4 2']
})
export const TimerIcon = makeIcon('Timer', {
  d: ['M10 2h4', 'M12 14l3-3'],
  circles: [{ cx: 12, cy: 14, r: 8 }]
})
