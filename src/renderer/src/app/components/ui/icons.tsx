/**
 * Single bundled SVG icon bridge for app, backed 100% by HugeIcons strokes.
 * Zero external runtime icon library imports.
 */
import * as H from '@renderer/selfimpulse/components/HugeIcons'
import type { HugeIconComponent, HugeIconProps } from '@renderer/selfimpulse/components/HugeIcons'

export type UiIcon = HugeIconComponent
export type LucideIcon = HugeIconComponent
export type IconProps = HugeIconProps

/* The restore (un-maximize) mark: a smaller square offset down-left inside
   the frame, the universal "this window is already maximized" glyph. Drawn
   here because the bundled HugeIcons set has no window-state pair. */
export function RestoreSquare({ size, className, strokeWidth = 1.6, ...rest }: HugeIconProps) {
  /* Classic restore glyph via occlusion: outlined back square, then the
   * front square FILLED with the theme background so it hides the back
   * square's crossing strokes. Two overlapping outlines (or a solid
   * front block) collapse into a χ²-like scribble at 14px caption size —
   * this reads instantly at any size and in every theme. */
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
      {...rest}
    >
      <rect x="9" y="3" width="11" height="11" rx="2" />
      <rect x="4" y="8" width="11" height="11" rx="2" fill="var(--color-background, #000)" />
    </svg>
  );
}

export const Activity = H.Activity03
export const AlertTriangle = H.Alert02
export const AlignLeft = H.Text
export const AppWindow = H.LayoutDashboard
export const AppWindowMac = H.LayoutDashboard
export const ArrowBigUp = H.ArrowUp02
export const ArrowDown = H.ArrowDown02
export const ArrowDownRight = H.ArrowDownLeft01
export const ArrowDownUp = H.ArrowDataTransferHorizontal
export const ArrowLeft = H.ArrowLeft02
export const ArrowRight = H.ArrowRight02
export const ArrowRightLeft = H.ArrowDataTransferHorizontal
export const ArrowUp = H.ArrowUp02
export const ArrowUpDown = H.ArrowDataTransferHorizontal
export const ArrowUpRight = H.ArrowUpRight01
export const AtSign = H.AtSign
export const BadgeCheck = H.BadgeCheck
export const BarChart3 = H.Presentation01
/* NOT H.Radio01: that glyph is a radio set — the notification bell drew a
 * radio with a dial. The bundled set has no bell, so draw one here like
 * RestoreSquare. Export name stays `Bell` for its consumers. */
export function Bell({ size, className, strokeWidth = 1.6, ...rest }: HugeIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
      {...rest}
    >
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}
export const BookMarked = H.Bookmark01
export const BookOpen = H.Book01
export const Bot = H.Bot
export const Boxes = H.Boxes
export const Braces = H.Braces
export const Brain = H.Brain01
export const BrainCircuit = H.BrainCircuit
export const Briefcase = H.Toolbox
export const Building2 = H.Building01
export const Cable = H.Plug01
export const Calendar = H.Calendar03
export const CalendarClock = H.CalendarClock
export const CalendarDays = H.Calendar03
export const ChartColumnBig = H.Presentation01
export const Check = H.Tick02
export const CheckCheck = H.TickDouble02
export const CheckCircle2 = H.CircleCheck
export const CheckIcon = H.Tick02
export const ChevronDown = H.ChevronDown
export const ChevronDownIcon = H.ChevronDown
export const ChevronLeft = H.ChevronLeft
export const ChevronRight = H.ChevronRight
export const ChevronRightIcon = H.ChevronRight
export const ChevronUp = H.ChevronUp
export const ChevronUpIcon = H.ChevronUp
export const ChevronsDown = H.UnfoldMore
export const ChevronsDownUp = H.UnfoldMore
export const ChevronsUp = H.UnfoldMore
export const ChevronsUpDown = H.UnfoldMore
export const Circle = H.Circle
export const CircleAlert = H.AlertCircle
export const CircleCheck = H.CircleCheck
export const CircleDashed = H.Loading04
export const CircleDot = H.Circle
export const CircleIcon = H.Circle
export const Clock = H.Clock01
export const Clock3 = H.Clock01
export const Cloud = H.Cloud
export const Code2 = H.Code
export const Coins = H.CircleDollarSign
export const Columns2 = H.PanelLeft
export const Command = H.Command
export const Contact = H.UserCircle
export const Copy = H.Copy01
export const Cpu = H.Cpu
export const CreditCard = H.Wallet01
export const Database = H.Database02
export const DollarSign = H.CircleDollarSign
export const Download = H.Download04
export const Eraser = H.Delete02
export const ExternalLink = H.ExternalLink
export const Eye = H.Eye
export const EyeOff = H.EyeOff
export const File = H.File01
export const FileCode = H.FileCode
export const FileCode2 = H.FileCode
export const FileDiff = H.FileDiff
export const FileImage = H.FileImage
export const FilePlus2 = H.FileAdd
export const FileSearch = H.FileSearch
export const FileSpreadsheet = H.FileSpreadsheet
export const FileText = H.File02
export const FileWarning = H.FileLock
export const FileX = H.File01
export const FileX2 = H.File01
export const Filter = H.PreferenceHorizontal
export const FlaskConical = H.FlaskConical
export const Folder = H.Folder01
export const FolderClosed = H.Folder01
export const FolderGit2 = H.FolderGit2
export const FolderKey = H.Folder01
export const FolderOpen = H.FolderOpen
export const FolderPlus = H.FolderAdd
export const FolderTree = H.HierarchySquare01
export const FolderUp = H.FolderOpen
export const Gauge = H.Gauge
export const GitBranch = H.GitBranch
export const GitFork = H.GitBranch
export const GitMerge = H.GitPullRequest
export const GitPullRequest = H.GitPullRequest
export const Globe = H.Globe02
export const Globe2 = H.Globe02
export const Goal = H.Diamond01
export const Grid2x2 = H.LayoutDashboard
export const GripVertical = H.DragDropVertical
export const HardDrive = H.HardDrive
export const Hash = H.Hash
export const Headphones = H.Ear
export const Heart = H.Sparkles
export const HelpCircle = H.CircleQuestionMark
export const History = H.History
/* Home, the keyboard and the layout marks are drawn here: the bundled set offers an office
   building for the first and a mark that reads as a robot for the second. */
function drawn(paths: string, name: string): UiIcon {
  const Drawn: UiIcon = ({ size = 24, className, strokeWidth, fill: _fill, ...rest }) => (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth ?? 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...rest}
    >
      <path d={paths} />
    </svg>
  )
  ;(Drawn as { displayName?: string }).displayName = name
  return Drawn
}
export const Home = drawn(
  'M3.5 10.8 12 3.8l8.5 7M5.5 9.3v8.7a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9.3M9.75 20v-4.5a2.25 2.25 0 0 1 4.5 0V20',
  'Home',
)
export const Hourglass = H.Hourglass
export const Image = H.Image01
export const Inbox = H.Inbox
export const KeyRound = H.KeyRound
export const Keyboard = drawn(
  'M4.5 6h15a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 15.5v-7A2.5 2.5 0 0 1 4.5 6ZM6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8',
  'Keyboard',
)
export const Landmark = H.Building01
export const Layers = H.Layers01
export const LayoutGrid = H.LayoutDashboard
export const LayoutTemplate = H.LayoutDashboard
export const Library = H.Library
export const LifeBuoy = H.CircleQuestionMark
export const Lightbulb = H.Idea01
export const Link2 = H.Link04
export const List = H.ListView
export const ListChecks = H.Task01
export const ListTree = H.HierarchySquare02
export const Loader2 = H.Loading03
export const Lock = H.Lock
export const LogIn = H.ArrowRight02
export const Mail = H.Message01
export const MailQuestion = H.MessageCircle
export const Map = H.Route01
export const MapPin = H.Pin
export const Maximize2 = H.Maximize01
/* NOT H.Radio01 (the old collision made megaphone/radio/bell one glyph).
 * The bundled set has no megaphone — drawn here like RestoreSquare. */
export function Megaphone({ size, className, strokeWidth = 1.6, ...rest }: HugeIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
      {...rest}
    >
      <path d="m3 11 18-5v12L3 14v-3z" />
      <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
    </svg>
  );
}
export const MessageCircle = H.MessageCircle
export const MessageCircleQuestion = H.MessageCircle
export const MessageSquare = H.Message01
export const MessageSquareOff = H.Message01
export const MessageSquarePlus = H.MessageEdit01
export const MessageSquareQuote = H.TextQuote
export const MessageSquareReply = H.MessageMultiple01
export const MessageSquareWarning = H.AlertCircle
export const MessagesSquare = H.MessageMultiple01
export const Mic = H.Mic01
export const Minus = H.MinusSign
export const Monitor = H.Monitor
export const MonitorSmartphone = H.MonitorUp
export const Moon = H.Moon02
export const MoonStar = H.Moon02
export const MoreHorizontal = H.MoreHorizontal
export const MousePointerClick = H.MousePointerClick
export const Network = H.HierarchySquare01
export const Newspaper = H.NotebookText
export const Orbit = H.Aperture
export const Package = H.Package
export const PackageOpen = H.Package
export const Palette = H.Palette
export const PanelLeft = H.PanelLeft
export const PanelLeftClose = H.PanelLeftClose
export const PanelRight = H.PanelRight
export const PanelRightClose = H.PanelRightClose
export const PanelsTopLeft = H.LayoutDashboard
export const Attachment = H.Attachment01
export const Pause = H.Pause
export const PenLine = H.PencilLine
export const PenSquare = H.Edit02
export const PenTool = H.Pencil
export const Pencil = H.Pencil
export const Pin = H.Pin
export const Play = H.Play
export const Plug = H.Plug01
export const PlugZap = H.Plug01
export const Plus = H.Add01
export const Puzzle = H.Boxes
export const Quote = H.TextQuote
export const Radio = H.Radio01
export const ReceiptText = H.ScrollText
export const RefreshCw = H.Refresh
export const Repeat2 = H.RotateCw
export const Reply = H.CornerDownLeft
export const Rocket = H.Flash
export const RotateCcw = H.RotateCcw
export const RotateCw = H.RotateCw
export const Route = H.Route01
export const Columns3 = drawn('M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v11h-4z', 'Columns3')
export const Rows2 = drawn('M4 5.5h16v5H4zM4 13.5h16v5H4z', 'Rows2')
export const Rows3 = drawn('M4 6.5h16M4 12h16M4 17.5h16', 'Rows3')
export const Save = H.FloppyDisk
export const Scale = H.Scale
export const ScanSearch = H.ScanSearch
export const ScrollText = H.ScrollText
export const Search = H.Search02
export const SearchIcon = H.Search02
export const SearchX = H.Search02
export const Send = H.Sent
export const Server = H.Server
export const ServerCog = H.ServerCog
export const Settings = H.Settings02
export const Settings2 = H.PreferenceHorizontal
export const Share2 = H.Share01
export const ShieldAlert = H.ShieldAlert
export const ShieldCheck = H.ShieldCheck
export const Siren = H.Alert02
export const Slash = H.Slash
export const SlidersHorizontal = H.PreferenceHorizontal
export const Sparkle = H.Sparkles
export const Sparkles = H.Sparkles
/* NOT H.Square01: that glyph is an abstract squiggle (its paths draw
 * curls, not a square) — at caption-button sizes it rendered as a
 * χ²-like scribble in the window chrome's Maximize button (and as a
 * blob in the composer stop button). A plain rounded square, drawn
 * here like RestoreSquare, is what every `Square` consumer expects. */
export function Square({ size, className, strokeWidth = 1.6, ...rest }: HugeIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
      {...rest}
    >
      <rect x="4.5" y="4.5" width="15" height="15" rx="2" />
    </svg>
  );
}
export const SquareArrowOutUpRight = H.ExternalLink
export const SquareTerminal = H.SquareTerminal
export const Star = H.Sparkles
export const Sun = H.Sun03
export const SunMedium = H.Sun03
export const Table = H.Table01
export const Table2 = H.Table01
export const Target = H.Diamond01
export const Telescope = H.ScanSearch
export const Terminal = H.Terminal
export const TerminalSquare = H.SquareTerminal
export const ThumbsDown = H.ThumbsDown
export const ThumbsUp = H.ThumbsUp
export const Timer = H.Timer02
export const Trash2 = H.Delete02
export const TrendingDown = H.ArrowDown02
export const TrendingUp = H.ArrowUpRight01
export const TriangleAlert = H.Alert02
export const Unplug = H.Plug01
export const User = H.User
export const UserCheck = H.User
export const UserPlus = H.UserPlus
export const UserRound = H.UserCircle
export const Users = H.Users
export const Wallet = H.Wallet01
export const Waypoints = H.Route01
export const Webhook = H.Webhook
export const WrapText = H.Text
export const Wrench = H.Wrench01
export const X = H.Cancel01
export const XCircle = H.CancelCircle
export const XIcon = H.Cancel01
export const Zap = H.Flash

/* ============================================================================
   LEGACY BARREL MIGRATION (UI audit consolidation)
   ----------------------------------------------------------------------------
   Everything below moved here from the deleted legacy barrel
   (src/components/icons.tsx) so this shim is the one icon authority:
   the name-based Icon registry (ICONS/Icon/IconName), its stateful-pair
   system, and the legacy tree's unique aliases. References are
   H-namespaced. Aliases that duplicated a shim export were dropped in
   favor of the shim's definition (identical drawings, except
   Settings2/UserRound/Waypoints/Square where the shim's hand-chosen
   glyph wins for direct imports; the ICONS registry still references
   the legacy drawings directly by name).
   ========================================================================= */
export const ICON_SIZES = {
  xs: 12,
  sm: 13,
  md: 16,
  lg: 18,
  xl: 22
} as const

export type IconSize = keyof typeof ICON_SIZES

/** The thickness every glyph lands on screen, whatever size it is set at. */
export const ICON_STROKE_PX = 1.05

/** HugeIcons draws on a 24-unit grid, so the attribute has to grow as the glyph shrinks. */
export function iconStrokeWidth(size: IconSize): number {
  return Math.round(((ICON_STROKE_PX * 24) / ICON_SIZES[size]) * 100) / 100
}

export const ICONS = {
  // Running state. `stop` and `stopped` are the two halves of one idea: the first
  // is a control, the second is a fact about something that already ended.
  activity: H.Activity03,
  spinner: H.Loading03,
  pending: H.Loading04,
  pause: H.Pause,
  play: H.Play,
  power: H.Power,
  stop: H.StopCircle,
  stopped: H.Square01,
  timer: H.Timer02,
  hourglass: H.Hourglass,
  clock: H.Clock01,
  history: H.History,
  refresh: H.Refresh,
  refreshCw: H.Refresh,
  reset: H.RotateCcw,
  undo: H.Undo,

  // Verdicts. Red is only ever a verdict, so `alert` and `caution` are the two
  // weights of it: something stopped you, something asks you to look.
  confirm: H.Tick02,
  check: H.Tick02,
  checkAll: H.TickDouble02,
  confirmCircle: H.CircleCheck,
  cancelCircle: H.CancelCircle,
  alert: H.OctagonAlert,
  caution: H.Alert02,
  info: H.InformationCircle,
  ban: H.Ban,
  close: H.Cancel01,

  // Creating, moving, connecting.
  add: H.Add01,
  plus: H.Add01,
  copy: H.Copy01,
  download: H.Download04,
  send: H.ArrowUp02,
  attach: H.Attachment01,
  capture: H.Camera01,
  scan: H.Scan,
  search: H.Search02,
  externalLink: H.ExternalLink,
  link: H.Link04,
  connector: H.Plug01,
  pair: H.Handshake,
  mention: H.AtSign,
  branch: H.GitBranch,
  commit: H.GitCommit,
  pullRequest: H.GitPullRequest,
  route: H.Route01,
  signal: H.SignalFull01,
  webhook: H.Webhook,
  command: H.Command,
  keyboard: Keyboard,
  tune: H.PreferenceHorizontal,
  settings: H.Settings02,
  settingsFine: H.Settings02,
  quick: H.Flash,
  help: H.CircleQuestionMark,

  // Where a thing lives.
  file: H.File01,
  files: H.Files01,
  fileNew: H.FileAdd,
  fileText: H.File02,
  fileCode: H.FileCode,
  fileCheck: H.FileCheck,
  fileUp: H.FileUpload,
  output: H.FileExport,
  folder: H.Folder01,
  folderNew: H.FolderAdd,
  folderOpen: H.FolderOpen,
  folderSearch: H.FolderSearch,
  archive: H.Archive02,
  inbox: H.Inbox,
  library: H.Library,
  book: H.Book01,
  notebook: H.Notebook01,
  bookmark: H.Bookmark01,
  scroll: H.Scroll,
  stamp: H.Stamp,
  table: H.Table01,
  list: H.ListView,
  plan: H.Task01,
  grid: H.LayoutDashboard,
  layers: H.Layers01,
  package: H.Package,
  database: H.Database02,
  server: H.Server,
  terminal: H.Terminal,
  monitor: H.Monitor,
  globe: H.Globe02,
  presentation: H.Presentation01,
  video: H.Video01,

  // Who and what the agent is working as.
  user: H.User,
  users: H.Users,
  brain: H.Brain01,
  model: H.BrainCircuit,
  cpu: H.Cpu,
  memory: H.MemoryStick,
  tool: H.Toolbox,
  builtin: H.Package,
  flask: H.FlaskConical,
  gem: H.Gem,
  idea: H.Idea01,
  spark: H.Sparkles,
  palette: H.Palette,
  pen: H.Pencil,
  pin: H.Pin,
  gauge: H.Gauge,
  scale: H.Scale,
  eye: H.Eye,
  eyeOff: H.EyeOff,
  key: H.Key02,
  lock: H.Lock,
  shield: H.Shield01,
  shieldOff: H.ShieldOff,
  shieldAlert: H.ShieldAlert,
  shieldDenied: H.ShieldBan,
  badgeCheck: H.BadgeCheck,
  moon: H.Moon02,
  sun: H.Sun03,
  eclipse: H.Eclipse,
  cloud: H.Cloud,
  diamond: H.Diamond01,
  square: H.Square01,
  circle: H.Circle,
  dot: H.Circle,
  radio: H.Radio01,
  smile: H.Smile,
  ellipsis: H.MoreHorizontal,
  minimize: H.Minimize,
  panelClose: H.PanelRightClose,
  calendar: H.Calendar03,
  trash: H.Delete02,

  // Voice and text surfaces.
  message: H.Message01,
  speak: H.VolumeHigh,
  speakOff: H.VolumeOff,
  dictate: H.Mic01,
  dictateOff: H.MicOff01,
  audio: H.AudioLines,
  listening: H.Ear,
  reasoning: H.Brain01,
  searching: H.Search02,

  // Arrows.
  arrowLeft: H.ArrowLeft02,
  arrowRight: H.ArrowRight02,
  arrowUp: H.ArrowUp02,
  arrowUpRight: H.ArrowUpRight01,
  chevronDown: H.ChevronDown,
  chevronLeft: H.ChevronLeft,
  chevronRight: H.ChevronRight,
  voteUp: H.ThumbsUp,
  voteDown: H.ThumbsDown,

  // Channel providers. The set ships no brand marks, so a channel is drawn
  // as the shape of what it carries and named in words beside the glyph.
  discord: H.MessageEdit01,
  slack: H.Hash,
  telegram: H.Sent,
  whatsapp: H.Telephone,
  teams: H.Users,
  imessage: H.MessageCircle,
  matrix: H.HierarchySquare01,
  google: H.Globe02,
  browser: H.Globe02,
  vault: H.Vault,
  wifi: H.Wifi01,
  wifiOff: H.WifiDisconnected01,
  flame: H.Flame,
} as const satisfies Record<string, H.HugeIconComponent>

export type IconName = keyof typeof ICONS

/** The concepts that carry a live/awaiting state, drawn once as line and once heavier. */
const STATEFUL = ['spark', 'connector', 'folder', 'folderOpen', 'file', 'shield', 'stop', 'voteUp', 'voteDown'] as const

export type StatefulIconName = (typeof STATEFUL)[number]

export const STATEFUL_ICON_NAMES: readonly StatefulIconName[] = STATEFUL

export function Icon({
  name,
  size = 'md',
  color = 'currentColor',
  active = false,
  className,
  spin = false
}: {
  name: IconName
  size?: IconSize
  color?: string
  active?: boolean
  className?: string
  spin?: boolean
}) {
  // Names that reach this component from data (`getIcon(manifest.id)`, the
  // settings rows, a channel record) are not checked by the compiler, and an
  // undefined component would take the whole view down. An unmapped word draws
  // the neutral marker instead: visible, obviously wrong, and not a crash.
  const Glyph: H.HugeIconComponent = ICONS[name] ?? ICONS.dot
  const pixelSize = ICON_SIZES[size]
  const isStateful = (STATEFUL as readonly string[]).includes(name)
  // A stroke drawing has no body to fill, so the active half of a stateful pair
  // is the same geometry drawn heavier (and the fill flipped for any inner
  // true-fill shapes). The affordance swaps; the drawing does not.
  const engaged = active && isStateful
  return (
    <Glyph
      size={pixelSize}
      stroke={color}
      strokeWidth={engaged ? Math.round((iconStrokeWidth(size) + 0.6) * 100) / 100 : iconStrokeWidth(size)}
      fill={engaged ? 'currentColor' : undefined}
      aria-hidden="true"
      className={spin ? [className, 'animate-spin'].filter(Boolean).join(' ') : className}
    />
  )
}

export default Icon

/**
 * SelfImpulse UI surfaces keep their component code and
 * use these names. The drawings come from HugeIcons via HugeIcons.tsx — the one
 * glyph module the app owns — so there is no second icon dependency.
 */
export const FilePlus = H.FileAdd
export const Shield = H.Shield01
export const Archive = H.Archive02
export const Minimize2 = H.Minimize01
export const Undo2 = H.Undo02
export const Wifi = H.Wifi01
export const WifiOff = H.WifiDisconnected01

export const CircleUserRound = H.UserCircle
export const Info = H.InformationCircle
export const Presentation = H.Presentation01
export const Redo2 = H.Redo02


export const ArrowDownLeft = H.ArrowDownLeft01


export const Camera = H.Camera01


export const ChevronLeftIcon = H.ChevronLeft


export const CircleStop = H.StopCircle


export const FileDown = H.FileDownload


export const Fingerprint = H.FingerprintPattern


export const Grid3x3 = H.LayoutDashboard

export const GripVerticalIcon = H.DragDropVertical


export const Heading1 = H.Heading01

export const Heading2 = H.Heading02


export const MicOff = H.MicOff01

export const MinusIcon = H.MinusSign

export const MoreHorizontalIcon = H.MoreHorizontal


export const MoveRight = H.ArrowRight02


export const PanelLeftIcon = H.PanelLeft


export const Phone = H.Telephone


export const SendHorizontal = H.Sent


export const Slack = H.Hash


export const SquarePen = H.Edit02


export const Type = H.Text

export const Upload = H.Upload04


export const Volume2 = H.VolumeHigh


export const Workflow = H.WorkflowSquare01


// Drawings whose HugeIcons component already carries the app-facing name.
export const AlertCircle = H.AlertCircle
export const Aperture = H.Aperture
export const Ban = H.Ban
export const Bold = H.Bold
export const CircleDollarSign = H.CircleDollarSign
export const Clipboard = H.Clipboard
export const ClipboardPaste = H.ClipboardPaste
export const Code = H.Code
export const CornerDownLeft = H.CornerDownLeft
export const FileArchive = H.FileArchive
export const FileKey = H.FileKey
export const FileLock = H.FileLock
export const FolderSearch = H.FolderSearch
export const Hand = H.Hand
export const Handshake = H.Handshake
export const ImageOff = H.ImageOff
export const Italic = H.Italic
export const Laptop = H.Laptop
export const LockKeyhole = H.LockKeyhole
export const MonitorUp = H.MonitorUp
export const NotebookText = H.NotebookText
export const Paintbrush = H.Paintbrush
export const PanelBottom = H.PanelBottom
export const PanelBottomClose = H.PanelBottomClose
export const PanelLeftOpen = H.PanelLeftOpen
export const PanelRightOpen = H.PanelRightOpen
export const PencilLine = H.PencilLine
export const PinOff = H.PinOff
export const Power = H.Power
export const QrCode = H.QrCode
export const ScanEye = H.ScanEye
export const Scissors = H.Scissors
export const ShieldOff = H.ShieldOff
export const SwatchBook = H.SwatchBook
export const TextQuote = H.TextQuote
export const ToggleLeft = H.ToggleLeft
